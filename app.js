import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// ==========================================
// 1. إعدادات Supabase والبيانات الأساسية
// ==========================================
const SUPABASE_URL = 'https://kgnhbjlrjkvtxsfjkwos.supabase.co';
const SUPABASE_KEY = 'sb_publishable_WhfjXDDquJO1VRrGnb_Lfg_Fy9vQ9JX';
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const RACK_LAYOUT = [
    { name: 'A', levels: 4, room: 'الغرفة الأولى', x: 3.6, z: 2.4, rotY: -Math.PI / 2 },
    { name: 'B', levels: 4, room: 'الغرفة الأولى', x: 3.6, z: 0.0, rotY: -Math.PI / 2 },
    { name: 'C', levels: 4, room: 'الغرفة الأولى', x: 3.6, z: -2.4, rotY: -Math.PI / 2 },

    { name: 'Q', levels: 3, room: 'الغرفة الأولى', x: -1.4, z: 4.1, rotY: Math.PI },
    { name: 'D', levels: 4, room: 'الغرفة الأولى', x: -2.0, z: 1.6, rotY: Math.PI / 2 },
    { name: 'E', levels: 4, room: 'الغرفة الأولى', x: -2.0, z: -0.8, rotY: Math.PI / 2 },

    { name: 'G', levels: 4, room: 'الغرفة الأولى', x: -1.4, z: -4.5, rotY: 0 },
    { name: 'F', levels: 4, room: 'الغرفة الأولى', x: 0.9, z: -4.5, rotY: 0 },

    { name: 'H', levels: 4, room: 'المستودع 2', x: 0.8, z: -10.6, rotY: -Math.PI / 2 },
    { name: 'I', levels: 3, room: 'المستودع 2', x: 0.8, z: -13.0, rotY: -Math.PI / 2 },
    { name: 'J', levels: 4, room: 'المستودع 2', x: -1.6, z: -14.9, rotY: 0 },
    { name: 'L', levels: 4, room: 'المستودع 2', x: -4.0, z: -13.5, rotY: Math.PI / 2 },
    { name: 'M', levels: 3, room: 'المستودع 2', x: -1.8, z: -8.7, rotY: Math.PI }
];

const CAMERA_VIEWS = {
    overview: { pos: new THREE.Vector3(-2.0, 25.0, 15.0), target: new THREE.Vector3(-2.0, 1.0, -8.5) },
    room1: { pos: new THREE.Vector3(0.8, 4.4, 9.2), target: new THREE.Vector3(0.8, 1.4, -0.5) },
    solarRoom: { pos: new THREE.Vector3(-4.8, 3.6, -1.8), target: new THREE.Vector3(-4.8, 1.2, 2.5) },
    hallway: { pos: new THREE.Vector3(-5.8, 3.2, -1.5), target: new THREE.Vector3(-5.8, 1.4, -13.5) },
    room2: { pos: new THREE.Vector3(-1.6, 6.2, -5.0), target: new THREE.Vector3(-1.6, 1.4, -11.8) },
    callcenter: { pos: new THREE.Vector3(-3.6, 4.2, -13.8), target: new THREE.Vector3(-3.6, 1.2, -19.2) }
};

const ALL_SHELVES = [];
RACK_LAYOUT.forEach(r => {
    for (let i = 1; i <= r.levels; i++) {
        ALL_SHELVES.push(`${r.name}${i}`);
    }
});

let shipments = [];
let archive = [];
let auditLogs = [];
let failedQueue = [];
const savedUnknownFingerprints = new Set(JSON.parse(localStorage.getItem('warehouse_unknown_fps') || '[]'));

function persistUnknownFingerprints() {
    localStorage.setItem('warehouse_unknown_fps', JSON.stringify([...savedUnknownFingerprints]));
}

// ==========================================
// قاعدة بيانات IndexedDB لحفظ الشحنات الفاشلة نهائياً مع صورها
// ==========================================
function openFailedDB() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open('warehouse_failed_db', 1);
        req.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains('failed_items')) {
                db.createObjectStore('failed_items', { keyPath: 'id' });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function saveFailedItemToDB(item) {
    try {
        const db = await openFailedDB();
        const tx = db.transaction('failed_items', 'readwrite');
        const { previewUrl, ...storable } = item;
        tx.objectStore('failed_items').put(storable);
    } catch (err) {
        console.error('FailedDB save error:', err);
    }
}

async function deleteFailedItemFromDB(id) {
    try {
        const db = await openFailedDB();
        const tx = db.transaction('failed_items', 'readwrite');
        tx.objectStore('failed_items').delete(id);
    } catch (err) {
        console.error('FailedDB delete error:', err);
    }
}

async function clearFailedDB() {
    try {
        const db = await openFailedDB();
        const tx = db.transaction('failed_items', 'readwrite');
        tx.objectStore('failed_items').clear();
    } catch (err) {
        console.error('FailedDB clear error:', err);
    }
}

async function loadFailedQueueFromDB() {
    try {
        const db = await openFailedDB();
        const tx = db.transaction('failed_items', 'readonly');
        const req = tx.objectStore('failed_items').getAll();
        req.onsuccess = () => {
            const items = req.result || [];
            items.sort((a, b) => new Date(b.time) - new Date(a.time));
            failedQueue = items.map(item => ({
                ...item,
                previewUrl: item.file ? URL.createObjectURL(item.file) : ''
            }));
            updateFailedBadge();
        };
    } catch (err) {
        console.error('FailedDB load error:', err);
    }
}

let geminiApiKey = localStorage.getItem('warehouse_gemini_key') || '';
let agingDays = parseInt(localStorage.getItem('warehouse_aging_days') || '15', 10);
let currentShelfId = null;

let isHeatmapActive = false;
let pickingPathGroup = null;
let pathPulseMesh = null;
let pathCurve = null;

const shelfRegistry = new Map();
const interactiveMeshes = [];
const ceilingFans = [];
let highlightedShelves = new Set();

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ==========================================
// 2. نظام الإشعارات العائمة ونوافذ الحوار العصرية
// ==========================================
const toastStack = document.getElementById('toast-stack');

function showToast(msg, type = 'success') {
    if (type === true) type = 'error';
    if (type === false) type = 'success';

    const el = document.createElement('div');
    el.className = `toast-item ${type}`;
    const icon = type === 'error' ? '✕' : type === 'warning' ? '!' : '✓';
    el.innerHTML = `<span>${icon}</span><span>${msg}</span>`;
    toastStack.appendChild(el);

    setTimeout(() => {
        el.classList.add('fade-out');
        setTimeout(() => el.remove(), 260);
    }, 3800);
}

const dialogModal = document.getElementById('custom-dialog-modal');
const dialogIcon = document.getElementById('dialog-icon');
const dialogTitle = document.getElementById('dialog-title');
const dialogMessage = document.getElementById('dialog-message');
const dialogInputWrap = document.getElementById('dialog-input-wrap');
const dialogInput = document.getElementById('dialog-input');
const dialogSelect = document.getElementById('dialog-select');
const dialogConfirmBtn = document.getElementById('dialog-confirm-btn');
const dialogCancelBtn = document.getElementById('dialog-cancel-btn');

function openCustomDialog({
    title = 'تأكيد',
    message = '',
    type = 'info',
    confirmText = 'تأكيد',
    cancelText = 'إلغاء',
    showCancel = true,
    mode = 'confirm',
    defaultValue = '',
    placeholder = '',
    options = []
}) {
    return new Promise((resolve) => {
        dialogTitle.textContent = title;
        dialogMessage.textContent = message;

        dialogIcon.className = `dialog-icon ${type}`;
        dialogIcon.textContent = type === 'danger' ? '🗑' : type === 'warning' ? '⇄' : type === 'success' ? '✓' : '!';

        dialogConfirmBtn.textContent = confirmText;
        dialogConfirmBtn.className = `btn ${type === 'danger' ? 'btn-danger' : type === 'warning' ? 'btn-warning' : 'btn-primary'}`;

        dialogCancelBtn.textContent = cancelText;
        dialogCancelBtn.classList.toggle('hidden', !showCancel);

        dialogInputWrap.classList.toggle('hidden', mode === 'confirm');
        dialogInput.classList.toggle('hidden', mode !== 'input');
        dialogSelect.classList.toggle('hidden', mode !== 'select');

        if (mode === 'input') {
            dialogInput.value = defaultValue;
            dialogInput.placeholder = placeholder;
        } else if (mode === 'select') {
            dialogSelect.innerHTML = '';
            options.forEach(opt => {
                const o = document.createElement('option');
                o.value = opt.value;
                o.textContent = opt.label;
                if (opt.value === defaultValue) o.selected = true;
                dialogSelect.appendChild(o);
            });
        }

        dialogModal.classList.remove('hidden');

        if (mode === 'input') setTimeout(() => dialogInput.focus(), 50);
        if (mode === 'select') setTimeout(() => dialogSelect.focus(), 50);

        const cleanup = (result) => {
            dialogModal.classList.add('hidden');
            dialogConfirmBtn.onclick = null;
            dialogCancelBtn.onclick = null;
            dialogModal.onclick = null;
            document.removeEventListener('keydown', onKey);
            resolve(result);
        };

        const onConfirm = () => {
            if (mode === 'input') cleanup(dialogInput.value.trim());
            else if (mode === 'select') cleanup(dialogSelect.value);
            else cleanup(true);
        };

        const onCancel = () => cleanup(mode === 'confirm' ? false : null);

        const onKey = (e) => {
            if (e.key === 'Escape') onCancel();
            if (e.key === 'Enter') {
                e.preventDefault();
                onConfirm();
            }
        };

        dialogConfirmBtn.onclick = onConfirm;
        dialogCancelBtn.onclick = onCancel;
        dialogModal.onclick = (e) => {
            if (e.target === dialogModal) onCancel();
        };
        document.addEventListener('keydown', onKey);
    });
}

function calculateUniqueTotals(items) {
    const uniqueShipments = new Map();
    items.forEach(s => {
        const key = (s.tracking_number || s.pkg_code || s.id).toUpperCase();
        if (!uniqueShipments.has(key)) {
            uniqueShipments.set(key, {
                weight: Number(s.weight_kg || 0),
                cbm: Number(s.cbm || 0)
            });
        } else {
            const existing = uniqueShipments.get(key);
            if (Number(s.weight_kg || 0) > existing.weight) existing.weight = Number(s.weight_kg || 0);
            if (Number(s.cbm || 0) > existing.cbm) existing.cbm = Number(s.cbm || 0);
        }
    });

    let totalWeight = 0;
    let totalCbm = 0;
    uniqueShipments.forEach(v => {
        totalWeight += v.weight;
        totalCbm += v.cbm;
    });
    return { totalWeight, totalCbm, uniqueCount: uniqueShipments.size };
}

function generateSequentialCode(prefixBase, shelfId) {
    const prefix = `${prefixBase}-${shelfId}-`;
    const allCodes = new Set([
        ...shipments.map(s => (s.pkg_code || '').toUpperCase()),
        ...archive.map(s => (s.pkg_code || '').toUpperCase())
    ]);
    let num = 1;
    while (allCodes.has(`${prefix}${String(num).padStart(2, '0')}`)) {
        num++;
    }
    return `${prefix}${String(num).padStart(2, '0')}`;
}

function generateUnknownCode(shelfId) {
    return generateSequentialCode('UNKNOWN', shelfId);
}

function generateReturnedCode(shelfId) {
    return generateSequentialCode('RETURN', shelfId);
}

function getFileFingerprint(file, shelfId) {
    if (!file) return '';
    return `${shelfId}_${file.name}_${file.size}_${file.lastModified}`;
}

// ==========================================
// 3. إعداد مشهد Three.js (نفس التصميم المعتمد)
// ==========================================
const container = document.getElementById('canvas-container');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xeef2f6);
scene.fog = new THREE.Fog(0xeef2f6, 35, 78);

const camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.1, 150);
camera.position.copy(CAMERA_VIEWS.overview.pos);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
container.appendChild(renderer.domElement);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.maxPolarAngle = Math.PI / 2 - 0.03;
controls.minDistance = 2;
controls.maxDistance = 52;
controls.target.copy(CAMERA_VIEWS.overview.target);

let cameraAnim = null;

function flyCameraTo(pos, target) {
    cameraAnim = {
        startPos: camera.position.clone(),
        endPos: pos.clone(),
        startTarget: controls.target.clone(),
        endTarget: target.clone(),
        progress: 0
    };
}

const hemiLight = new THREE.HemisphereLight(0xffffff, 0xdbeafe, 1.08);
hemiLight.position.set(-2, 26, -10);
scene.add(hemiLight);

const dirLight = new THREE.DirectionalLight(0xffffff, 0.85);
dirLight.position.set(12, 24, 10);
dirLight.castShadow = true;
dirLight.shadow.mapSize.set(2048, 2048);
dirLight.shadow.camera.left = -22;
dirLight.shadow.camera.right = 18;
dirLight.shadow.camera.top = 20;
dirLight.shadow.camera.bottom = -28;
dirLight.shadow.bias = -0.0005;
scene.add(dirLight);

const room1Light = new THREE.PointLight(0xfffbeb, 0.55, 15);
room1Light.position.set(0.8, 3.4, 0);
scene.add(room1Light);

const solarLight = new THREE.PointLight(0xfffbeb, 0.55, 12);
solarLight.position.set(-4.8, 3.4, 1.4);
scene.add(solarLight);

const room2Light = new THREE.PointLight(0xfffbeb, 0.55, 14);
room2Light.position.set(-1.6, 3.4, -11.8);
scene.add(room2Light);

const ccLight = new THREE.PointLight(0xfffbeb, 0.6, 14);
ccLight.position.set(-3.6, 3.4, -19.2);
scene.add(ccLight);

function createMarbleTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 0, 512, 512);

    for (let i = 0; i < 45; i++) {
        ctx.strokeStyle = i % 2 === 0 ? 'rgba(100, 116, 139, 0.16)' : 'rgba(71, 85, 105, 0.1)';
        ctx.lineWidth = 1 + Math.random() * 2.5;
        ctx.beginPath();
        let x = Math.random() * 512;
        let y = Math.random() * 512;
        ctx.moveTo(x, y);
        for (let s = 0; s < 5; s++) {
            x += (Math.random() - 0.5) * 140;
            y += (Math.random() - 0.5) * 140;
            ctx.lineTo(x, y);
        }
        ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
    ctx.lineWidth = 2;
    ctx.strokeRect(0, 0, 256, 256);
    ctx.strokeRect(256, 0, 256, 256);
    ctx.strokeRect(0, 256, 256, 256);
    ctx.strokeRect(256, 256, 256, 256);

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(10, 10);
    return tex;
}

function createCeilingFan(x, y, z) {
    const fan = new THREE.Group();
    fan.position.set(x, y, z);

    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 });
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.45), whiteMat);
    rod.position.y = 0.22;
    fan.add(rod);

    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.08, 16), whiteMat);
    fan.add(hub);

    const blades = new THREE.Group();
    for (let i = 0; i < 3; i++) {
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.02, 0.14), whiteMat);
        blade.position.x = 0.42;
        const holder = new THREE.Group();
        holder.rotation.y = (i * Math.PI * 2) / 3;
        holder.add(blade);
        blades.add(holder);
    }
    fan.add(blades);
    scene.add(fan);
    ceilingFans.push(blades);
}

function createACUnit(x, y, z, rotY) {
    const ac = new THREE.Group();
    ac.position.set(x, y, z);
    ac.rotation.y = rotY;

    const body = new THREE.Mesh(
        new THREE.BoxGeometry(1.1, 0.32, 0.24),
        new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.25 })
    );
    ac.add(body);

    const vent = new THREE.Mesh(
        new THREE.BoxGeometry(0.96, 0.06, 0.03),
        new THREE.MeshStandardMaterial({ color: 0x334155 })
    );
    vent.position.set(0, -0.09, 0.12);
    ac.add(vent);

    scene.add(ac);
}

const warehouseDoors = [];

function createDoor(x, y, z, rotY, isAluminum = false) {
    const doorGroup = new THREE.Group();
    doorGroup.position.set(x, y, z);
    doorGroup.rotation.y = rotY;

    const frameMat = new THREE.MeshStandardMaterial({
        color: isAluminum ? 0x94a3b8 : 0x4a2c16,
        roughness: isAluminum ? 0.35 : 0.6
    });
    const panelMat = new THREE.MeshStandardMaterial({
        color: isAluminum ? 0xcbd5e1 : 0x8b5a2b,
        roughness: isAluminum ? 0.3 : 0.65
    });

    // الإطار الثابت للباب
    const topFrame = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.12, 0.26), frameMat);
    topFrame.position.y = 1.15;
    doorGroup.add(topFrame);

    const leftFrame = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.26, 0.26), frameMat);
    leftFrame.position.x = -0.53;
    doorGroup.add(leftFrame);

    const rightFrame = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.26, 0.26), frameMat);
    rightFrame.position.x = 0.53;
    doorGroup.add(rightFrame);

    // مفصل دوران ضلفة الباب (Pivot) لكي يفتح ويغلق بشكل واقعي
    const hingePivot = new THREE.Group();
    hingePivot.position.set(-0.49, 0, 0);

    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.98, 2.2, 0.16), panelMat);
    panel.position.set(0.49, 0, 0);
    hingePivot.add(panel);

    const handleMat = new THREE.MeshStandardMaterial({ color: 0xd4d4d8, metalness: 0.85, roughness: 0.2 });
    const handleFront = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.03, 0.08), handleMat);
    handleFront.position.set(0.84, -0.05, 0.11);
    hingePivot.add(handleFront);

    const handleBack = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.03, 0.08), handleMat);
    handleBack.position.set(0.84, -0.05, -0.11);
    hingePivot.add(handleBack);

    doorGroup.add(hingePivot);
    scene.add(doorGroup);

    warehouseDoors.push({
        pivot: hingePivot,
        worldPos: new THREE.Vector3(x, 0, z),
        currentAngle: 0
    });
}


function createCeilingLight(x, y, z) {
    const lamp = new THREE.Mesh(
        new THREE.CylinderGeometry(0.22, 0.22, 0.05, 16),
        new THREE.MeshBasicMaterial({ color: 0xffffff })
    );
    lamp.position.set(x, y, z);
    scene.add(lamp);
}

function createOfficeChair(x, z, rotY) {
    const chair = new THREE.Group();
    chair.position.set(x, 0, z);
    chair.rotation.y = rotY;

    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7 });
    const chromeMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.8, roughness: 0.2 });

    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.06, 8), chromeMat);
    base.position.y = 0.05;
    chair.add(base);

    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.4), chromeMat);
    stem.position.y = 0.25;
    chair.add(stem);

    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.08, 0.46), darkMat);
    seat.position.y = 0.46;
    seat.castShadow = true;
    chair.add(seat);

    const back = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.58, 0.06), darkMat);
    back.position.set(0, 0.78, -0.2);
    back.castShadow = true;
    chair.add(back);

    scene.add(chair);
}

function buildSolarRoom() {
    const panelMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.2, metalness: 0.6 });
    const frameMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.7, roughness: 0.3 });

    for (let i = 0; i < 2; i++) {
        const panelGroup = new THREE.Group();
        const solarPanel = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.9, 1.1), panelMat);
        const solarFrame = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.94, 1.14), frameMat);
        panelGroup.add(solarFrame, solarPanel);
        panelGroup.position.set(-6.55, 0.95, 0.6 + i * 1.25);
        panelGroup.rotation.z = -0.1;
        panelGroup.castShadow = true;
        scene.add(panelGroup);
    }

    const batteryMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 });
    const battery = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.95, 0.45), batteryMat);
    battery.position.set(-6.2, 0.475, -0.9);
    battery.castShadow = true;
    scene.add(battery);

    const screen = new THREE.Mesh(
        new THREE.BoxGeometry(0.02, 0.16, 0.2),
        new THREE.MeshBasicMaterial({ color: 0x1e293b })
    );
    screen.position.set(-5.92, 0.65, -0.9);
    scene.add(screen);

    const longBoxMat = new THREE.MeshStandardMaterial({ color: 0xb88655, roughness: 0.85 });
    const longBox = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.55, 2.3), longBoxMat);
    longBox.position.set(-5.95, 0.32, 1.2);
    longBox.rotation.z = -0.25;
    longBox.castShadow = true;
    scene.add(longBox);

    const cabinetMat = new THREE.MeshStandardMaterial({ color: 0x8d6e63, roughness: 0.65 });
    const cabinet = new THREE.Mesh(new THREE.BoxGeometry(0.55, 2.2, 2.4), cabinetMat);
    cabinet.position.set(-3.18, 1.1, 0.4);
    cabinet.castShadow = true;
    scene.add(cabinet);

    createOfficeChair(-4.35, 2.1, -Math.PI / 2);

    const windowMat = new THREE.MeshStandardMaterial({
        color: 0xbae6fd,
        transparent: true,
        opacity: 0.65,
        roughness: 0.1
    });
    const backWin = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.7, 0.12), windowMat);
    backWin.position.set(-3.8, 1.9, 4.78);
    scene.add(backWin);

    createDoor(-5.8, 1.1, 4.8, 0, false);
    createCeilingFan(-4.8, 3.4, 1.4);
    createCeilingLight(-4.8, 3.55, 3.2);
}

function buildBathroom() {
    const tileMat = new THREE.MeshStandardMaterial({ color: 0xd6b88d, roughness: 0.5 });
    const bathFloor = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 2.8), tileMat);
    bathFloor.rotation.x = -Math.PI / 2;
    bathFloor.position.set(-3.4, 0.01, -6.6);
    bathFloor.receiveShadow = true;
    scene.add(bathFloor);

    const glassMat = new THREE.MeshStandardMaterial({
        color: 0xe0f2fe,
        transparent: true,
        opacity: 0.45,
        roughness: 0.1
    });
    const showerGlass = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.1, 1.25), glassMat);
    showerGlass.position.set(-3.2, 1.05, -5.9);
    scene.add(showerGlass);

    const showerHead = new THREE.Mesh(
        new THREE.CylinderGeometry(0.08, 0.1, 0.04, 12),
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.8 })
    );
    showerHead.position.set(-2.4, 2.1, -5.9);
    scene.add(showerHead);

    const ceramicMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.2 });
    const toiletBase = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.16, 0.42, 16), ceramicMat);
    toiletBase.position.set(-2.5, 0.21, -7.4);
    scene.add(toiletBase);

    const toiletTank = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.42, 0.38), ceramicMat);
    toiletTank.position.set(-2.25, 0.55, -7.4);
    scene.add(toiletTank);

    const shelf = new THREE.Mesh(
        new THREE.BoxGeometry(0.65, 0.06, 0.26),
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4 })
    );
    shelf.position.set(-3.8, 0.95, -7.78);
    scene.add(shelf);

    const mirror = new THREE.Mesh(
        new THREE.BoxGeometry(0.6, 0.85, 0.04),
        new THREE.MeshStandardMaterial({ color: 0xbae6fd, metalness: 0.9, roughness: 0.05 })
    );
    mirror.position.set(-3.8, 1.55, -7.85);
    scene.add(mirror);
}

function buildCallCenter() {
    const deskTopMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35 });
    const legMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5 });
    const dividerMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.7 });

    const cx = -3.6;
    const cz = -19.2;

    const desk = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.07, 1.35), deskTopMat);
    desk.position.set(cx, 0.76, cz);
    desk.castShadow = true;
    desk.receiveShadow = true;
    scene.add(desk);

    const legOffsets = [[-1.75, -0.58], [1.75, -0.58], [-1.75, 0.58], [1.75, 0.58]];
    legOffsets.forEach(([lx, lz]) => {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.75, 0.08), legMat);
        leg.position.set(cx + lx, 0.375, cz + lz);
        scene.add(leg);
    });

    const divider = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.36, 0.05), dividerMat);
    divider.position.set(cx, 0.97, cz);
    scene.add(divider);

    const laptopMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.3 });
    const screenMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });

    [-1.1, 0, 1.1].forEach(dx => {
        const px = cx + dx;
        createOfficeChair(px, cz + 1.05, Math.PI);
        createOfficeChair(px, cz - 1.05, 0);

        const base1 = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.02, 0.22), laptopMat);
        base1.position.set(px, 0.81, cz + 0.42);
        scene.add(base1);

        const scr1 = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.2, 0.02), screenMat);
        scr1.position.set(px, 0.91, cz + 0.31);
        scene.add(scr1);

        const base2 = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.02, 0.22), laptopMat);
        base2.position.set(px, 0.81, cz - 0.42);
        scene.add(base2);
    });

    const cabinetMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.5 });
    const cabinet = new THREE.Mesh(new THREE.BoxGeometry(0.55, 1.15, 1.6), cabinetMat);
    cabinet.position.set(-0.85, 0.575, cz);
    cabinet.castShadow = true;
    scene.add(cabinet);

    const windowMat = new THREE.MeshStandardMaterial({
        color: 0xbae6fd,
        transparent: true,
        opacity: 0.65,
        roughness: 0.1
    });
    const ccWin = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.7, 2.2), windowMat);
    ccWin.position.set(-0.42, 1.9, cz);
    scene.add(ccWin);

    createACUnit(cx, 3.15, -22.18, 0);
    createCeilingFan(cx, 3.4, cz);
}

function buildEnvironment() {
    const marbleMat = new THREE.MeshStandardMaterial({
        map: createMarbleTexture(),
        roughness: 0.3,
        metalness: 0.05
    });

    const floor1 = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 10.0), marbleMat);
    floor1.rotation.x = -Math.PI / 2;
    floor1.position.set(0.8, 0, -0.1);
    floor1.receiveShadow = true;
    scene.add(floor1);

    const floorSolar = new THREE.Mesh(new THREE.PlaneGeometry(4.0, 6.8), marbleMat);
    floorSolar.rotation.x = -Math.PI / 2;
    floorSolar.position.set(-4.8, 0, 1.4);
    floorSolar.receiveShadow = true;
    scene.add(floorSolar);

    const floorHallH = new THREE.Mesh(new THREE.PlaneGeometry(4.0, 3.2), marbleMat);
    floorHallH.rotation.x = -Math.PI / 2;
    floorHallH.position.set(-4.8, 0, -3.6);
    floorHallH.receiveShadow = true;
    scene.add(floorHallH);

    const floorHallV = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 11.0), marbleMat);
    floorHallV.rotation.x = -Math.PI / 2;
    floorHallV.position.set(-5.8, 0, -10.5);
    floorHallV.receiveShadow = true;
    scene.add(floorHallV);

    const floor2 = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 7.6), marbleMat);
    floor2.rotation.x = -Math.PI / 2;
    floor2.position.set(-1.6, 0, -11.8);
    floor2.receiveShadow = true;
    scene.add(floor2);

    const floorCC = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 6.4), marbleMat);
    floorCC.rotation.x = -Math.PI / 2;
    floorCC.position.set(-3.6, 0, -19.2);
    floorCC.receiveShadow = true;
    scene.add(floorCC);

    const wallMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.85 });
    const h = 3.6;

    const addWall = (w, d, x, z, height = h, yPos = h / 2) => {
        const wall = new THREE.Mesh(new THREE.BoxGeometry(w, height, d), wallMat);
        wall.position.set(x, yPos, z);
        wall.receiveShadow = true;
        scene.add(wall);
    };

    addWall(0.18, 10.0, 4.4, -0.1);
    addWall(7.2, 0.18, 0.8, -5.1);
    addWall(0.18, 6.9, -2.8, 1.45);
    addWall(0.18, 0.1, -2.8, -5.05);

    addWall(0.18, 6.8, -6.8, 1.4);
    addWall(4.0, 0.18, -4.8, 4.8);
    addWall(1.0, 0.18, -6.3, -2.0);
    addWall(2.0, 0.18, -3.8, -2.0);
    addWall(1.0, 0.18, -5.3, -2.0, 1.4, 2.9);

    addWall(0.18, 10.8, -4.8, -10.6);
    addWall(0.18, 14.0, -6.8, -9.0);

    addWall(2.8, 0.18, -3.4, -5.2);
    addWall(0.18, 2.8, -2.0, -6.6);
    addWall(6.4, 0.18, -1.6, -8.0);

    addWall(6.4, 0.18, -1.6, -15.6);
    addWall(0.18, 7.6, 1.6, -11.8);

    addWall(6.4, 0.18, -3.6, -22.4);
    addWall(0.18, 6.4, -0.4, -19.2);
    addWall(0.18, 6.4, -6.8, -19.2);
    addWall(0.5, 0.18, -6.55, -16.0);
    addWall(4.9, 0.18, -2.85, -16.0);
    addWall(1.0, 0.18, -5.8, -16.0, 1.4, 2.9);

    const safeBox = new THREE.Mesh(
        new THREE.BoxGeometry(0.65, 0.95, 0.6),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.5 })
    );
    safeBox.position.set(-4.0, 0.475, -8.7);
    safeBox.castShadow = true;
    scene.add(safeBox);

    const windowMat = new THREE.MeshStandardMaterial({
        color: 0xbae6fd,
        roughness: 0.1,
        metalness: 0.2,
        transparent: true,
        opacity: 0.65
    });
    const winRoom2 = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.6, 1.8), windowMat);
    winRoom2.position.set(1.58, 1.9, -13.0);
    scene.add(winRoom2);

    createDoor(1.2, 1.1, 4.85, 0, true);
    createDoor(-5.3, 1.1, -2.0, 0, false);
    createDoor(-4.8, 1.1, -6.6, -Math.PI / 2, false);
    createDoor(-4.8, 1.1, -10.0, -Math.PI / 2, false);
    createDoor(-5.8, 1.1, -16.0, 0, false);

    createACUnit(4.18, 3.15, -2.4, -Math.PI / 2);
    createACUnit(-1.6, 3.15, -15.38, 0);

    createCeilingFan(0.8, 3.4, 0);
    createCeilingFan(-1.6, 3.4, -11.8);

    createCeilingLight(0.8, 3.55, 2.2);
    createCeilingLight(0.8, 3.55, -2.2);
    createCeilingLight(-4.6, 3.55, -3.5);
    createCeilingLight(-5.8, 3.55, -6.5);
    createCeilingLight(-5.8, 3.55, -10.5);
    createCeilingLight(-5.8, 3.55, -14.0);
    createCeilingLight(-1.6, 3.55, -10.2);
    createCeilingLight(-1.6, 3.55, -13.4);

    buildSolarRoom();
    buildBathroom();
    buildCallCenter();
}

function createLabelTexture(text) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 256, 96);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, 240, 80);

    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 54px Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 50);

    const tex = new THREE.CanvasTexture(canvas);
    tex.anisotropy = 4;
    return tex;
}

function buildRacks() {
    const postMat = new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.35, metalness: 0.45 });
    const rackWidth = 2.1;
    const rackDepth = 0.85;
    const rackHeight = 2.8;

    RACK_LAYOUT.forEach(cfg => {
        const rackGroup = new THREE.Group();
        rackGroup.position.set(cfg.x, 0, cfg.z);
        rackGroup.rotation.y = cfg.rotY;

        const postGeo = new THREE.BoxGeometry(0.08, rackHeight, 0.08);
        const offsets = [
            [-rackWidth / 2, -rackDepth / 2],
            [rackWidth / 2, -rackDepth / 2],
            [-rackWidth / 2, rackDepth / 2],
            [rackWidth / 2, rackDepth / 2]
        ];

        offsets.forEach(([px, pz]) => {
            const post = new THREE.Mesh(postGeo, postMat);
            post.position.set(px, rackHeight / 2, pz);
            post.castShadow = true;
            rackGroup.add(post);
        });

        const levelHeights = cfg.levels === 4
            ? [2.5, 1.72, 0.94, 0.16]
            : [2.3, 1.25, 0.18];

        for (let i = 0; i < cfg.levels; i++) {
            const shelfId = `${cfg.name}${i + 1}`;
            const y = levelHeights[i];

            const shelfMat = new THREE.MeshStandardMaterial({
                color: 0xea580c,
                roughness: 0.4,
                metalness: 0.2,
                emissive: 0x000000,
                emissiveIntensity: 0
            });

            const board = new THREE.Mesh(new THREE.BoxGeometry(rackWidth, 0.08, rackDepth), shelfMat);
            board.position.set(0, y, 0);
            board.castShadow = true;
            board.receiveShadow = true;
            board.userData = { shelfId };
            rackGroup.add(board);
            interactiveMeshes.push(board);

            const labelMat = new THREE.MeshBasicMaterial({ map: createLabelTexture(shelfId) });
            const labelPlate = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.13), labelMat);
            labelPlate.position.set(0, y, rackDepth / 2 + 0.01);
            labelPlate.userData = { shelfId };
            rackGroup.add(labelPlate);
            interactiveMeshes.push(labelPlate);

            const cargoGroup = new THREE.Group();
            cargoGroup.position.set(0, y + 0.04, 0);
            rackGroup.add(cargoGroup);

            const worldPos = new THREE.Vector3();
            board.updateMatrixWorld(true);
            rackGroup.updateMatrixWorld(true);
            board.getWorldPosition(worldPos);

            const frontDir = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), cfg.rotY);

            shelfRegistry.set(shelfId, {
                shelfId,
                rackName: cfg.name,
                levelNum: i + 1,
                totalLevels: cfg.levels,
                room: cfg.room,
                board,
                material: shelfMat,
                cargoGroup,
                worldPos,
                frontDir
            });
        }

        scene.add(rackGroup);
    });
}

function createCargoMesh(type) {
    if (type === 'كرتون') {
        const mat = new THREE.MeshStandardMaterial({ color: 0xb88655, roughness: 0.85 });
        return new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.36, 0.45), mat);
    }
    if (type === 'كيس') {
        const mat = new THREE.MeshStandardMaterial({ color: 0x6f835e, roughness: 0.9 });
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 10), mat);
        mesh.scale.set(1.2, 0.72, 1.0);
        return mesh;
    }
    if (type === 'راجع') {
        const mat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.7 });
        return new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.32, 0.42), mat);
    }
    const mat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.6 });
    return new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.18, 0.32), mat);
}

// ==========================================
// 4. خريطة الحرارة + مسار التجميع + التسكين الذكي
// ==========================================
function applyShelfColors() {
    shelfRegistry.forEach((entry, shelfId) => {
        if (highlightedShelves.has(shelfId)) return;

        if (!isHeatmapActive) {
            entry.material.color.setHex(0xea580c);
            entry.material.emissive.setHex(0x000000);
            entry.material.emissiveIntensity = 0;
            return;
        }

        const items = shipments.filter(s => s.shelf_id === shelfId);
        const count = items.length;
        const hasAging = items.some(s => isAging(s.created_at));
        const hasCompleteReady = items.some(s => {
            if (!s.pkg_total || s.pkg_total <= 1) return false;
            const arrived = shipments.filter(x => x.tracking_number === s.tracking_number).length;
            return arrived >= s.pkg_total;
        });

        if (count === 0) {
            entry.material.color.setHex(0x22c55e);
            entry.material.emissive.setHex(0x15803d);
            entry.material.emissiveIntensity = 0.15;
        } else if (hasAging || count >= 5) {
            entry.material.color.setHex(0xdc2626);
            entry.material.emissive.setHex(0x991b1b);
            entry.material.emissiveIntensity = 0.3;
        } else if (hasCompleteReady) {
            entry.material.color.setHex(0x2563eb);
            entry.material.emissive.setHex(0x1d4ed8);
            entry.material.emissiveIntensity = 0.25;
        } else {
            entry.material.color.setHex(0xeab308);
            entry.material.emissive.setHex(0xa16207);
            entry.material.emissiveIntensity = 0.2;
        }
    });
}

const toggleHeatmapBtn = document.getElementById('toggle-heatmap-btn');
const heatmapStatusPill = document.getElementById('heatmap-status-pill');
const heatmapLegend = document.getElementById('heatmap-legend');

toggleHeatmapBtn.addEventListener('click', () => {
    isHeatmapActive = !isHeatmapActive;
    toggleHeatmapBtn.classList.toggle('heatmap-on', isHeatmapActive);
    heatmapStatusPill.textContent = isHeatmapActive ? 'مفعّل' : 'إيقاف';
    heatmapLegend.classList.toggle('hidden', !isHeatmapActive);
    applyShelfColors();
    showToast(isHeatmapActive ? 'تم تفعيل خريطة الحرارة 3D' : 'تم إيقاف خريطة الحرارة');
});

function clearPickingPath() {
    if (pickingPathGroup) {
        scene.remove(pickingPathGroup);
        pickingPathGroup.traverse(obj => {
            if (obj.geometry) obj.geometry.dispose();
            if (obj.material) obj.material.dispose();
        });
        pickingPathGroup = null;
    }
    pathPulseMesh = null;
    pathCurve = null;
    document.getElementById('clear-path-btn').classList.add('hidden');
}

function drawPickingPath(shelfIds) {
    clearPickingPath();
    if (!shelfIds || shelfIds.length === 0) return;

    const uniqueShelves = [...new Set(shelfIds)].filter(id => shelfRegistry.has(id));
    if (!uniqueShelves.length) return;

    const room1Shelves = uniqueShelves.filter(id => shelfRegistry.get(id).room === 'الغرفة الأولى');
    const room2Shelves = uniqueShelves.filter(id => shelfRegistry.get(id).room === 'المستودع 2');

    const getFloorTarget = (id) => {
        const entry = shelfRegistry.get(id);
        const pt = entry.worldPos.clone().addScaledVector(entry.frontDir, 0.95);
        pt.y = 0.08;
        return pt;
    };

    const points = [
        new THREE.Vector3(1.2, 0.08, 4.4),
        new THREE.Vector3(0.8, 0.08, 2.2)
    ];

    if (room1Shelves.length > 0) {
        let remaining = [...room1Shelves];
        let curr = points[points.length - 1];
        while (remaining.length > 0) {
            remaining.sort((a, b) => curr.distanceTo(getFloorTarget(a)) - curr.distanceTo(getFloorTarget(b)));
            const nextId = remaining.shift();
            const targetPt = getFloorTarget(nextId);
            points.push(targetPt);
            curr = targetPt;
        }
    }

    if (room2Shelves.length > 0) {
        points.push(new THREE.Vector3(0.2, 0.08, -2.8));
        points.push(new THREE.Vector3(-3.0, 0.08, -3.0));
        points.push(new THREE.Vector3(-5.8, 0.08, -3.0));
        points.push(new THREE.Vector3(-5.8, 0.08, -10.0));
        points.push(new THREE.Vector3(-3.6, 0.08, -10.0));

        let remaining = [...room2Shelves];
        let curr = points[points.length - 1];
        while (remaining.length > 0) {
            remaining.sort((a, b) => curr.distanceTo(getFloorTarget(a)) - curr.distanceTo(getFloorTarget(b)));
            const nextId = remaining.shift();
            const targetPt = getFloorTarget(nextId);
            points.push(targetPt);
            curr = targetPt;
        }
    }

    const cleanPoints = [points[0]];
    for (let i = 1; i < points.length; i++) {
        if (points[i].distanceTo(cleanPoints[cleanPoints.length - 1]) > 0.25) {
            cleanPoints.push(points[i]);
        }
    }
    if (cleanPoints.length < 2) return;

    pickingPathGroup = new THREE.Group();
    pathCurve = new THREE.CatmullRomCurve3(cleanPoints, false, 'catmullrom', 0.18);

    const tubeGeo = new THREE.TubeGeometry(pathCurve, Math.max(40, cleanPoints.length * 16), 0.11, 8, false);
    const tubeMat = new THREE.MeshBasicMaterial({
        color: 0x06b6d4,
        transparent: true,
        opacity: 0.88
    });
    pickingPathGroup.add(new THREE.Mesh(tubeGeo, tubeMat));

    const ringGeo = new THREE.RingGeometry(0.22, 0.38, 24);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide });
    uniqueShelves.forEach(id => {
        const pt = getFloorTarget(id);
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(pt.x, 0.04, pt.z);
        pickingPathGroup.add(ring);
    });

    pathPulseMesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.2, 16, 16),
        new THREE.MeshBasicMaterial({ color: 0xffffff })
    );
    pickingPathGroup.add(pathPulseMesh);

    scene.add(pickingPathGroup);
    document.getElementById('clear-path-btn').classList.remove('hidden');
}

document.getElementById('clear-path-btn').addEventListener('click', () => {
    clearPickingPath();
    showToast('تم إخفاء مسار التجميع');
});

const smartSlotBox = document.getElementById('smart-slotting-box');
const smartSlotText = document.getElementById('smart-slotting-text');
const smartSlotActions = document.getElementById('smart-slotting-actions');

function hideSmartSlotting() {
    smartSlotBox.classList.add('hidden');
    smartSlotText.textContent = '';
    smartSlotActions.innerHTML = '';
}

function getNeighborShelf(shelfId) {
    const entry = shelfRegistry.get(shelfId);
    if (!entry) return null;
    const nextLevel = entry.levelNum < entry.totalLevels ? entry.levelNum + 1 : entry.levelNum - 1;
    const candidate = `${entry.rackName}${nextLevel}`;
    return shelfRegistry.has(candidate) ? candidate : null;
}

function evaluateSmartSlotting({ trackingNumber, clientCode, clientName, currentShelf, savedRecordId = null, pkgCode = '' }) {
    if (
        (!trackingNumber && !clientCode) ||
        (trackingNumber && (trackingNumber.startsWith('UNKNOWN-') || trackingNumber.startsWith('RETURN-')))
    ) {
        hideSmartSlotting();
        return;
    }

    let related = [];
    if (trackingNumber) {
        related = shipments.filter(s =>
            s.tracking_number &&
            s.tracking_number.toUpperCase() === trackingNumber.toUpperCase() &&
            s.shelf_id !== currentShelf &&
            s.id !== savedRecordId
        );
    }

    let isSameShipment = related.length > 0;

    if (!related.length && clientCode) {
        related = shipments.filter(s =>
            s.client_code &&
            s.client_code.toUpperCase() === clientCode.toUpperCase() &&
            s.shelf_id !== currentShelf &&
            s.id !== savedRecordId
        );
    }

    if (!related.length) {
        hideSmartSlotting();
        return;
    }

    const refItem = related[0];
    const targetShelf = refItem.shelf_id;
    const altShelf = getNeighborShelf(targetShelf);

    const msg = isSameShipment
        ? `الطرد (${refItem.pkg_sequence || '1/1'}) من نفس الشحنة موجود في <strong>${targetShelf}</strong>، يُنصح بوضع هذا الطرد في <strong>${targetShelf}</strong>${altShelf ? ` أو <strong>${altShelf}</strong>` : ''} لتجميع الشحنة في مكان واحد.`
        : `العميل <strong>${clientName || refItem.client_name || clientCode}</strong> لديه طرود أخرى في <strong>${targetShelf}</strong>، يُنصح بتجميع بضاعته في <strong>${targetShelf}</strong>${altShelf ? ` أو <strong>${altShelf}</strong>` : ''}.`;

    smartSlotText.innerHTML = msg;
    smartSlotActions.innerHTML = '';

    if (savedRecordId) {
        const moveBtn = document.createElement('button');
        moveBtn.className = 'btn btn-primary';
        moveBtn.textContent = `نقل سريع إلى ${targetShelf}`;
        moveBtn.onclick = async () => {
            const { error } = await supabaseClient
                .from('shipments')
                .update({ shelf_id: targetShelf })
                .eq('id', savedRecordId);

            if (!error) {
                await logAudit('نقل', {
                    tracking_number: trackingNumber,
                    pkg_code: pkgCode,
                    client_code: clientCode,
                    client_name: clientName,
                    from_shelf: currentShelf,
                    to_shelf: targetShelf,
                    details: `نقل تلقائي عبر التسكين الذكي من ${currentShelf} إلى ${targetShelf}`
                });
                hideSmartSlotting();
                showToast(`تم نقل ${pkgCode} إلى ${targetShelf} بنجاح`);
                await fetchAllData();
                focusOnShelf(targetShelf);
            }
        };
        smartSlotActions.appendChild(moveBtn);
    } else {
        const goBtn = document.createElement('button');
        goBtn.className = 'btn btn-primary';
        goBtn.textContent = `الانتقال لطابق ${targetShelf}`;
        goBtn.onclick = () => {
            openShelfDrawer(targetShelf);
            focusOnShelf(targetShelf);
            hideSmartSlotting();
        };
        smartSlotActions.appendChild(goBtn);
    }

    const dismissBtn = document.createElement('button');
    dismissBtn.className = 'btn btn-secondary';
    dismissBtn.textContent = 'تجاهل';
    dismissBtn.onclick = hideSmartSlotting;
    smartSlotActions.appendChild(dismissBtn);

    smartSlotBox.classList.remove('hidden');
}

document.getElementById('m-tracking').addEventListener('input', (e) => {
    evaluateSmartSlotting({
        trackingNumber: e.target.value.trim(),
        clientCode: document.getElementById('m-client-code').value.trim(),
        clientName: document.getElementById('m-client-name').value.trim(),
        currentShelf: currentShelfId
    });
});

document.getElementById('m-client-code').addEventListener('input', (e) => {
    evaluateSmartSlotting({
        trackingNumber: document.getElementById('m-tracking').value.trim(),
        clientCode: e.target.value.trim(),
        clientName: document.getElementById('m-client-name').value.trim(),
        currentShelf: currentShelfId
    });
});

// ==========================================
// 5. إدارة البيانات وقاعدة بيانات Supabase
// ==========================================
const syncDot = document.getElementById('sync-dot');

function isAging(isoDate) {
    if (!isoDate) return false;
    const diffDays = (Date.now() - new Date(isoDate).getTime()) / (1000 * 60 * 60 * 24);
    return diffDays >= agingDays;
}

function parseSequence(seqStr) {
    const match = String(seqStr || '1/1').match(/(\d+)\s*\/\s*(\d+)/);
    if (match) {
        return { index: parseInt(match[1], 10), total: parseInt(match[2], 10) };
    }
    return { index: 1, total: 1 };
}

function buildUniquePkgCode(tracking, rawPkgCode, seq) {
    let code = String(rawPkgCode || tracking).trim().toUpperCase();
    if (seq.total > 1 && !/PKG-\d+$/i.test(code)) {
        code = `${tracking}-PKG-${String(seq.index).padStart(2, '0')}`;
    }
    return code;
}

function formatDate(iso) {
    if (!iso) return '-';
    return new Date(iso).toLocaleString('ar-IQ', {
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    });
}

let liveSyncChannel = null;

async function logAudit(actionType, data) {
    try {
        const actor = currentUser ? currentUser.display_name : 'النظام';
        const actorUsername = currentUser ? currentUser.username : '';
        const baseDetails = data.details || '';
        const finalDetails = baseDetails.includes('بواسطة:') ? baseDetails : `${baseDetails} — بواسطة: ${actor}`;

        await supabaseClient.from('audit_logs').insert([{
            action_type: actionType,
            tracking_number: data.tracking_number || '',
            pkg_code: data.pkg_code || '',
            client_code: data.client_code || '',
            client_name: data.client_name || '',
            from_shelf: data.from_shelf || '',
            to_shelf: data.to_shelf || '',
            details: finalDetails
        }]);

        // بث فوري لجميع المتصلين في نفس اللحظة (بدون انتظار أو رفرش)
        if (liveSyncChannel) {
            liveSyncChannel.send({
                type: 'broadcast',
                event: 'warehouse_action',
                payload: {
                    actor,
                    actorUsername,
                    actionType,
                    pkgCode: data.pkg_code || data.tracking_number || '',
                    toShelf: data.to_shelf || data.from_shelf || ''
                }
            });
        }
    } catch (err) {
        console.error('Audit log error:', err);
    }
}

async function fetchAllData() {
    try {
        const { data: allShipments, error: sErr } = await supabaseClient
            .from('shipments')
            .select('*')
            .order('created_at', { ascending: false });

        if (sErr) throw sErr;

        shipments = (allShipments || []).filter(s => s.status === 'in_warehouse');
        archive = (allShipments || []).filter(s => s.status === 'delivered');

        const { data: logs, error: lErr } = await supabaseClient
            .from('audit_logs')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(2000);

        if (!lErr) auditLogs = logs || [];

        syncDot.classList.remove('offline');
        syncDot.classList.add('online');
        syncDot.title = 'متصل بقاعدة البيانات (مزامنة لحظية)';

        // تحديث المشهد الـ 3D وجميع النوافذ المفتوحة تلقائياً بدون رفرش
        syncCargo3D();
        if (currentShelfId && !shelfDrawer.classList.contains('hidden')) renderDrawerList();
        if (!auditModal.classList.contains('hidden')) renderAuditList();
        if (!archiveModal.classList.contains('hidden')) renderArchiveList();
        if (typeof storageModal !== 'undefined' && !storageModal.classList.contains('hidden')) updateStorageStats();
        if (searchInput && searchInput.value.trim()) {
            searchInput.dispatchEvent(new Event('input'));
        }
    } catch (err) {
        console.error('Supabase fetch error:', err);
        syncDot.classList.remove('online');
        syncDot.classList.add('offline');
        syncDot.title = 'خطأ في الاتصال بقاعدة البيانات';
    }
}

function setupRealtime() {
    if (liveSyncChannel) supabaseClient.removeChannel(liveSyncChannel);

    let syncDebounce = null;
    const triggerInstantSync = () => {
        clearTimeout(syncDebounce);
        syncDebounce = setTimeout(() => fetchAllData(), 150);
    };

    liveSyncChannel = supabaseClient
        .channel('warehouse-live-sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'shipments' }, triggerInstantSync)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'audit_logs' }, triggerInstantSync)
        .on('broadcast', { event: 'warehouse_action' }, ({ payload }) => {
            triggerInstantSync();
            // إظهار إشعار فوري لبقية الموظفين بما فعله زميلهم الآن
            if (payload && (!currentUser || payload.actorUsername !== currentUser.username)) {
                const shelfTxt = payload.toShelf ? ` (${payload.toShelf})` : '';
                showToast(`🔔 ${payload.actor}: ${payload.actionType} ${payload.pkgCode}${shelfTxt}`, 'info');
            }
        })
        .subscribe((status) => {
            if (status === 'SUBSCRIBED') {
                syncDot.classList.remove('offline');
                syncDot.classList.add('online');
            }
        });
}


function syncCargo3D() {
    let occupiedCount = 0;
    let agingCount = 0;

    shipments.forEach(s => {
        if (isAging(s.created_at)) agingCount++;
    });

    const totals = calculateUniqueTotals(shipments);

    shelfRegistry.forEach((entry, shelfId) => {
        while (entry.cargoGroup.children.length > 0) {
            entry.cargoGroup.remove(entry.cargoGroup.children[0]);
        }

        const items = shipments.filter(s => s.shelf_id === shelfId);
        if (items.length > 0) occupiedCount++;

        const maxVisible = Math.min(items.length, 8);
        for (let i = 0; i < maxVisible; i++) {
            const mesh = createCargoMesh(items[i].packaging_type || 'كيس');
            const col = i % 4;
            const row = Math.floor(i / 4);
            const x = -0.72 + col * 0.48;
            const y = items[i].packaging_type === 'طرد صغير' ? 0.09 + row * 0.2 : 0.18 + row * 0.34;
            const z = row === 0 ? 0.08 : -0.1;

            mesh.position.set(x, y, z);
            mesh.castShadow = true;
            mesh.userData = { shelfId };
            entry.cargoGroup.add(mesh);
        }
    });

    applyShelfColors();

    document.getElementById('total-shipments-badge').textContent = `${shipments.length} طرد`;
    document.getElementById('stat-racks').textContent = RACK_LAYOUT.length;
    document.getElementById('stat-occupied').textContent = occupiedCount;
    document.getElementById('stat-empty').textContent = ALL_SHELVES.length - occupiedCount;
    document.getElementById('stat-total-weight').textContent = `${totals.totalWeight.toFixed(2)} kg`;
    document.getElementById('stat-total-cbm').textContent = `${totals.totalCbm.toFixed(4)} CBM`;

    const agingBadge = document.getElementById('aging-alert-badge');
    if (agingCount > 0) {
        agingBadge.textContent = `${agingCount} متأخرة`;
        agingBadge.classList.remove('hidden');
    } else {
        agingBadge.classList.add('hidden');
    }
}



// ==========================================
// 6. التفاعل مع المشهد الـ 3D والسلايد بار
// ==========================================
const mainSidebar = document.getElementById('main-sidebar');
document.getElementById('toggle-sidebar-btn').addEventListener('click', () => {
    mainSidebar.classList.toggle('collapsed');
});

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let pointerDownPos = { x: 0, y: 0 };

renderer.domElement.addEventListener('pointerdown', (e) => {
    pointerDownPos = { x: e.clientX, y: e.clientY };
});

renderer.domElement.addEventListener('pointerup', (e) => {
    const dist = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
    if (dist > 6) return;

    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;

    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(interactiveMeshes, false);

    if (hits.length > 0) {
        const shelfId = hits[0].object.userData.shelfId;
        if (shelfId) {
            openShelfDrawer(shelfId);
            focusOnShelf(shelfId);
        }
    }
});

renderer.domElement.addEventListener('pointermove', (e) => {
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(interactiveMeshes, false);
    renderer.domElement.style.cursor = hits.length > 0 ? 'pointer' : 'grab';
});

function focusOnShelf(shelfId) {
    const entry = shelfRegistry.get(shelfId);
    if (!entry) return;
    const camPos = entry.worldPos.clone().addScaledVector(entry.frontDir, 2.8);
    camPos.y += 0.45;
    flyCameraTo(camPos, entry.worldPos);
}

// ==========================================
// 7. درج الطابق وإدارة الشحنات + نافذة التعديل العصرية
// ==========================================
const shelfDrawer = document.getElementById('shelf-drawer');
const drawerShelfTitle = document.getElementById('drawer-shelf-title');
const drawerShelfRoom = document.getElementById('drawer-shelf-room');
const drawerCount = document.getElementById('drawer-count');
const drawerWeight = document.getElementById('drawer-weight');
const drawerCbm = document.getElementById('drawer-cbm');
const shelfShipmentsList = document.getElementById('shelf-shipments-list');
const aiStatus = document.getElementById('ai-status');

const editModal = document.getElementById('edit-shipment-modal');
const editForm = document.getElementById('edit-shipment-form');
const editShelfSelect = document.getElementById('edit-shelf');

function openEditShipmentModal(item) {
    editShelfSelect.innerHTML = '';
    ALL_SHELVES.forEach(sh => {
        const opt = document.createElement('option');
        opt.value = sh;
        opt.textContent = `${sh} — ${shelfRegistry.get(sh)?.room || ''}`;
        if (sh === item.shelf_id) opt.selected = true;
        editShelfSelect.appendChild(opt);
    });

    document.getElementById('edit-id').value = item.id;
    document.getElementById('edit-modal-subtitle').textContent = `تعديل الطرد: ${item.pkg_code || item.tracking_number}`;
    document.getElementById('edit-tracking').value = item.tracking_number || '';
    document.getElementById('edit-pkg-code').value = item.pkg_code || item.tracking_number || '';
    document.getElementById('edit-seq').value = item.pkg_sequence || '1/1';
    document.getElementById('edit-client-code').value = item.client_code || '';
    document.getElementById('edit-client-name').value = item.client_name || '';
    document.getElementById('edit-weight').value = item.weight_kg ?? '';
    document.getElementById('edit-cbm').value = item.cbm ?? '';
    document.getElementById('edit-packaging').value = ['كيس', 'كرتون', 'طرد صغير', 'راجع'].includes(item.packaging_type) ? item.packaging_type : 'كيس';
    document.getElementById('edit-shipping-type').value = item.shipping_type || '';
    document.getElementById('edit-goods-type').value = item.goods_type || '';
    document.getElementById('edit-notes').value = item.notes || '';

    editModal.classList.remove('hidden');
}

function closeEditShipmentModal() {
    editModal.classList.add('hidden');
}

document.getElementById('close-edit-modal').addEventListener('click', closeEditShipmentModal);
document.getElementById('cancel-edit-btn').addEventListener('click', closeEditShipmentModal);
editModal.addEventListener('click', (e) => {
    if (e.target === editModal) closeEditShipmentModal();
});

editForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('edit-id').value;
    const oldItem = shipments.find(s => s.id === id);
    if (!oldItem) return;

    const tracking = document.getElementById('edit-tracking').value.trim().toUpperCase();
    const pkgCode = document.getElementById('edit-pkg-code').value.trim().toUpperCase();
    const seqStr = document.getElementById('edit-seq').value.trim() || '1/1';
    const seq = parseSequence(seqStr);
    const newShelf = editShelfSelect.value;

    if (!tracking || !pkgCode) {
        showToast('رقم التتبع ورمز الطرد مطلوبان', 'error');
        return;
    }

    const duplicate = shipments.find(s => s.id !== id && (s.pkg_code || '').toUpperCase() === pkgCode);
    if (duplicate) {
        showToast(`رمز الطرد (${pkgCode}) مستخدم بالفعل في الطابق ${duplicate.shelf_id}`, 'error');
        return;
    }

    const updatedFields = {
        tracking_number: tracking,
        pkg_code: pkgCode,
        shelf_id: newShelf,
        pkg_sequence: seqStr,
        pkg_index: seq.index,
        pkg_total: seq.total,
        client_code: document.getElementById('edit-client-code').value.trim(),
        client_name: document.getElementById('edit-client-name').value.trim(),
        weight_kg: parseFloat(document.getElementById('edit-weight').value) || 0,
        cbm: parseFloat(document.getElementById('edit-cbm').value) || 0,
        packaging_type: document.getElementById('edit-packaging').value,
        shipping_type: document.getElementById('edit-shipping-type').value.trim(),
        goods_type: document.getElementById('edit-goods-type').value.trim(),
        notes: document.getElementById('edit-notes').value.trim()
    };

    const saveBtn = document.getElementById('save-edit-btn');
    saveBtn.disabled = true;
    saveBtn.textContent = 'جاري الحفظ...';

    const { error } = await supabaseClient
        .from('shipments')
        .update(updatedFields)
        .eq('id', id);

    saveBtn.disabled = false;
    saveBtn.textContent = 'حفظ التعديلات';

    if (error) {
        showToast(`فشل حفظ التعديلات: ${error.message}`, 'error');
        return;
    }

    const shelfChanged = oldItem.shelf_id !== newShelf;
    await logAudit('تعديل', {
        tracking_number: updatedFields.tracking_number,
        pkg_code: updatedFields.pkg_code,
        client_code: updatedFields.client_code,
        client_name: updatedFields.client_name,
        from_shelf: oldItem.shelf_id,
        to_shelf: newShelf,
        details: shelfChanged
            ? `تعديل بيانات الطرد ونقله من ${oldItem.shelf_id} إلى ${newShelf}`
            : `تم تحديث بيانات الطرد (${updatedFields.weight_kg} kg | ${updatedFields.cbm} CBM)`
    });

    closeEditShipmentModal();
    showToast(`تم تحديث بيانات ${updatedFields.pkg_code} بنجاح`, 'success');
    await fetchAllData();
});

function openShelfDrawer(shelfId) {
    currentShelfId = shelfId;
    const entry = shelfRegistry.get(shelfId);
    drawerShelfTitle.textContent = `طابق ${shelfId}`;
    drawerShelfRoom.textContent = entry ? entry.room : '';
    aiStatus.textContent = '';
    hideSmartSlotting();
    renderDrawerList();
    shelfDrawer.classList.remove('hidden');
}

function getMultiPkgStatus(trackingNumber, pkgTotal) {
    if (!pkgTotal || pkgTotal <= 1) return null;
    const presentCount = shipments.filter(s => s.tracking_number === trackingNumber).length;
    const isComplete = presentCount >= pkgTotal;
    return {
        text: isComplete ? `مكتملة (${presentCount}/${pkgTotal})` : `ناقصة (${presentCount}/${pkgTotal})`,
        cls: isComplete ? 'badge-success' : 'badge-warning'
    };
}

function copyWhatsAppMessage(items, clientName, clientCode) {
    const totals = calculateUniqueTotals(items);
    const trackingList = [...new Set(items.map(s => s.tracking_number))].join('\n- ');

    const msg = `مرحباً ${clientName || 'عميلنا العزيز'} (${clientCode || ''})،\n` +
        `نود إعلامك بوصول شحنتك إلى مخزن الوسام إكسبريس وهي جاهزة للاستلام:\n` +
        `• عدد الطرود: ${items.length}\n` +
        `• الوزن الإجمالي: ${totals.totalWeight.toFixed(3)} kg\n` +
        `• الحجم الإجمالي: ${totals.totalCbm.toFixed(4)} CBM\n` +
        `• أرقام التتبع:\n- ${trackingList}\n` +
        `نسعد بخدمتكم دائماً.`;

    navigator.clipboard.writeText(msg).then(() => {
        showToast('تم نسخ رسالة الواتساب بنجاح!', 'success');
    });
}

function renderDrawerList() {
    const rawItems = shipments.filter(s => s.shelf_id === currentShelfId);
    const totals = calculateUniqueTotals(rawItems);

    drawerCount.textContent = rawItems.length;
    drawerWeight.textContent = `${totals.totalWeight.toFixed(2)} kg`;
    drawerCbm.textContent = `${totals.totalCbm.toFixed(4)} CBM`;
    shelfShipmentsList.innerHTML = '';

    if (rawItems.length === 0) {
        shelfShipmentsList.innerHTML = '<div class="empty-msg">الطابق فارغ حالياً</div>';
        return;
    }

    const q = (document.getElementById('search-input')?.value || '').trim().toLowerCase();
    const isMatch = (item) => {
        if (!q || ALL_SHELVES.map(x => x.toLowerCase()).includes(q)) return false;
        return (
            (item.client_name && item.client_name.toLowerCase().includes(q)) ||
            (item.client_code && item.client_code.toLowerCase().includes(q)) ||
            (item.tracking_number && item.tracking_number.toLowerCase().includes(q)) ||
            (item.pkg_code && item.pkg_code.toLowerCase().includes(q))
        );
    };

    // وضع الطرود المطابقة للبحث في أعلى القائمة تلقائياً
    const items = [...rawItems].sort((a, b) => Number(isMatch(b)) - Number(isMatch(a)));

    items.forEach(item => {
        const aging = isAging(item.created_at);
        const multi = getMultiPkgStatus(item.tracking_number, item.pkg_total);
        const isDeep = item.notes && (item.notes.includes('الوضع العميق') || item.notes.includes('استخراج عميق'));
        const isUnknown = (item.tracking_number || '').startsWith('UNKNOWN-') || (item.notes && item.notes.includes('غير معلوم'));
        const isReturned = item.packaging_type === 'راجع' || (item.notes && item.notes.includes('راجع للمخزن'));
        const matched = isMatch(item);

        const card = document.createElement('div');
        card.className = `shipment-card ${aging ? 'aging' : ''} ${matched ? 'search-match' : ''}`;
        card.innerHTML = `
            <div class="shipment-top-row">
                <div class="shipment-code">${item.pkg_code || item.tracking_number}</div>
                ${matched ? `<span class="badge-match">مطابق للبحث</span>` : ''}
                ${isReturned ? `<span class="badge-returned">راجع للمخزن</span>` : ''}
                ${isUnknown ? `<span class="badge-unknown">غير معلوم</span>` : ''}
                ${isDeep ? `<span class="badge-deep">أُدخلت بالوضع العميق</span>` : ''}
                ${multi ? `<span class="${multi.cls}">${multi.text}</span>` : ''}
                ${aging ? `<span class="badge badge-danger">متأخرة</span>` : ''}
            </div>
            <div class="shipment-client">${item.client_name || 'بدون اسم'} ${item.client_code ? `(${item.client_code})` : ''}</div>
            <div class="shipment-specs">
                <span class="spec-chip">${Number(item.weight_kg || 0)} kg</span>
                <span class="spec-chip">${Number(item.cbm || 0)} CBM</span>
                <span class="spec-chip">طرد ${item.pkg_sequence || '1/1'}</span>
                <span class="spec-chip">${item.packaging_type || 'كيس'}</span>
            </div>
            ${item.shipping_type || item.goods_type ? `<div class="shipment-meta">${item.shipping_type || ''} ${item.goods_type ? `| ${item.goods_type}` : ''}</div>` : ''}
            ${item.notes ? `<div class="shipment-meta">ملاحظة: ${item.notes}</div>` : ''}
            <div class="shipment-meta">أُدخلت: ${formatDate(item.created_at)}</div>
            <div class="shipment-actions">
                <button class="btn btn-edit" data-action="edit" data-id="${item.id}">تعديل</button>
                <button class="btn btn-whatsapp" data-action="wa" data-id="${item.id}">واتساب</button>
                <button class="btn btn-warning" data-action="move" data-id="${item.id}">نقل</button>
                <button class="btn btn-success" data-action="deliver" data-id="${item.id}">تسليم</button>
                <button class="btn btn-danger" data-action="delete" data-id="${item.id}">حذف</button>
            </div>
        `;
        shelfShipmentsList.appendChild(card);
    });
}


shelfShipmentsList.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const { action, id } = btn.dataset;
    const item = shipments.find(s => s.id === id);
    if (!item) return;

    if (action === 'edit') {
        openEditShipmentModal(item);
    } else if (action === 'wa') {
        const sameShipment = shipments.filter(s => s.tracking_number === item.tracking_number);
        copyWhatsAppMessage(sameShipment.length ? sameShipment : [item], item.client_name, item.client_code);
    } else if (action === 'move') {
        const shelfOptions = ALL_SHELVES.map(sh => ({
            value: sh,
            label: `${sh} — ${shelfRegistry.get(sh)?.room || ''}`
        }));

        const target = await openCustomDialog({
            title: 'نقل الطرد إلى طابق آخر',
            message: `اختر الطابق الجديد للطرد (${item.pkg_code}):`,
            type: 'warning',
            mode: 'select',
            defaultValue: item.shelf_id,
            options: shelfOptions,
            confirmText: 'نقل الآن',
            cancelText: 'إلغاء'
        });

        if (!target || target === item.shelf_id) return;
        const oldShelf = item.shelf_id;
        const { error } = await supabaseClient.from('shipments').update({ shelf_id: target }).eq('id', id);
        if (error) { showToast('خطأ في النقل', 'error'); return; }
        await logAudit('نقل', {
            tracking_number: item.tracking_number, pkg_code: item.pkg_code,
            client_code: item.client_code, client_name: item.client_name,
            from_shelf: oldShelf, to_shelf: target,
            details: `تم نقل الطرد من ${oldShelf} إلى ${target}`
        });
        showToast(`تم نقل ${item.pkg_code} إلى ${target}`, 'success');
        await fetchAllData();
    } else if (action === 'deliver') {
        const ok = await openCustomDialog({
            title: 'تأكيد تسليم الطرد',
            message: `هل تريد تسليم الطرد (${item.pkg_code}) للعميل ونقله إلى الأرشيف؟`,
            type: 'success',
            mode: 'confirm',
            confirmText: 'نعم، تسليم',
            cancelText: 'إلغاء'
        });
        if (!ok) return;

        const { error } = await supabaseClient
            .from('shipments')
            .update({ status: 'delivered', delivered_at: new Date().toISOString() })
            .eq('id', id);
        if (error) { showToast('خطأ في التسليم', 'error'); return; }
        await logAudit('تسليم', {
            tracking_number: item.tracking_number, pkg_code: item.pkg_code,
            client_code: item.client_code, client_name: item.client_name,
            from_shelf: item.shelf_id, details: `تم تسليم الطرد للعميل ونقله للأرشيف`
        });
        showToast(`تم تسليم ${item.pkg_code} بنجاح`, 'success');
        await fetchAllData();
    } else if (action === 'delete') {
        const ok = await openCustomDialog({
            title: 'تأكيد الحذف النهائي',
            message: `هل أنت متأكد من حذف الطرد (${item.pkg_code}) نهائياً؟ لا يمكن التراجع عن هذا الإجراء.`,
            type: 'danger',
            mode: 'confirm',
            confirmText: 'حذف نهائياً',
            cancelText: 'تراجع'
        });
        if (!ok) return;

        const { error } = await supabaseClient.from('shipments').delete().eq('id', id);
        if (error) { showToast('خطأ في الحذف', 'error'); return; }
        await logAudit('حذف', {
            tracking_number: item.tracking_number, pkg_code: item.pkg_code,
            client_code: item.client_code, client_name: item.client_name,
            from_shelf: item.shelf_id, details: `تم حذف الطرد نهائياً من النظام`
        });
        showToast(`تم حذف ${item.pkg_code}`, 'warning');
        await fetchAllData();
    }
});

async function saveShipmentToDB(record) {
    const pkgUpper = (record.pkg_code || '').trim().toUpperCase();
    if (!pkgUpper) {
        return { ok: false, reason: 'لا يوجد رقم تتبع أو رمز طرد — يمكنك حفظه كطرد غير معلوم' };
    }

    const duplicate = shipments.find(s => (s.pkg_code || '').trim().toUpperCase() === pkgUpper);
    if (duplicate) {
        return { ok: false, reason: `طرد مكرر (${record.pkg_sequence}): موجود مسبقاً في الطابق ${duplicate.shelf_id}` };
    }

    const { data, error } = await supabaseClient.from('shipments').insert([record]).select();
    if (error) {
        if (error.code === '23505') {
            return { ok: false, reason: `مسجل مسبقاً في قاعدة البيانات (${record.pkg_code})` };
        }
        return { ok: false, reason: `خطأ قاعدة بيانات: ${error.message}` };
    }

    const savedRow = data && data[0] ? data[0] : null;

    await logAudit('إدخال', {
        tracking_number: record.tracking_number,
        pkg_code: record.pkg_code,
        client_code: record.client_code,
        client_name: record.client_name,
        to_shelf: record.shelf_id,
        details: `إدخال طرد ${record.pkg_sequence} (${record.weight_kg} kg | ${record.cbm} CBM)${record.notes ? ` — ${record.notes}` : ''}`
    });

    await fetchAllData();

    if (savedRow && currentShelfId === record.shelf_id) {
        evaluateSmartSlotting({
            trackingNumber: record.tracking_number,
            clientCode: record.client_code,
            clientName: record.client_name,
            currentShelf: record.shelf_id,
            savedRecordId: savedRow.id,
            pkgCode: record.pkg_code
        });
    }

    return { ok: true, savedRow };
}

document.getElementById('manual-add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentShelfId) return;

    const tracking = document.getElementById('m-tracking').value.trim().toUpperCase();
    const seqStr = document.getElementById('m-seq').value.trim() || '1/1';
    const seq = parseSequence(seqStr);
    const pkgCode = buildUniquePkgCode(tracking, document.getElementById('m-pkg-code').value.trim(), seq);

    const res = await saveShipmentToDB({
        tracking_number: tracking,
        pkg_code: pkgCode,
        client_code: document.getElementById('m-client-code').value.trim(),
        client_name: document.getElementById('m-client-name').value.trim(),
        weight_kg: parseFloat(document.getElementById('m-weight').value) || 0,
        cbm: parseFloat(document.getElementById('m-cbm').value) || 0,
        pkg_sequence: seqStr,
        pkg_index: seq.index,
        pkg_total: seq.total,
        packaging_type: document.getElementById('m-packaging').value,
        shipping_type: document.getElementById('m-shipping-type').value.trim(),
        goods_type: document.getElementById('m-goods-type').value.trim(),
        notes: document.getElementById('m-notes').value.trim(),
        shelf_id: currentShelfId,
        status: 'in_warehouse'
    });

    if (res.ok) {
        e.target.reset();
        showToast(`تم حفظ ${pkgCode} في ${currentShelfId}`, 'success');
    } else {
        showToast(res.reason, 'error');
    }
});

// ==========================================
// 8. محرك الرؤية الخارق (المرحلة السريعة + المرحلة الجنائية العميقة)
// ==========================================
let cachedFastModel = null;
let cachedDeepModel = null;
let cachedAvailableModels = null;

async function fetchAvailableModelsList() {
    if (cachedAvailableModels) return cachedAvailableModels;

    const listUrl = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(geminiApiKey)}`;
    const res = await fetch(listUrl);
    const data = await res.json();

    if (!res.ok) {
        throw new Error(data.error?.message || `HTTP ${res.status} عند فحص المفتاح`);
    }

    cachedAvailableModels = (data.models || [])
        .filter(m => {
            const name = (m.name || '').toLowerCase();
            const supportsGen = m.supportedGenerationMethods && m.supportedGenerationMethods.includes('generateContent');
            const isNotVision =
                name.includes('tts') ||
                name.includes('audio') ||
                name.includes('embedding') ||
                name.includes('imagen') ||
                name.includes('veo') ||
                name.includes('live');
            return supportsGen && !isNotVision;
        })
        .map(m => m.name);

    return cachedAvailableModels;
}

async function getModelsForMode(isDeepMode = false) {
    if (!isDeepMode && cachedFastModel) return [cachedFastModel];
    if (isDeepMode && cachedDeepModel) return [cachedDeepModel];

    const available = await fetchAvailableModelsList();

    const priority = isDeepMode
        ? [
            'models/gemini-3.5-pro',
            'models/gemini-3.5-flash',
            'models/gemini-3.0-pro',
            'models/gemini-3.0-flash',
            'models/gemini-2.5-pro',
            'models/gemini-3.5-flash-lite',
            'models/gemini-2.5-flash-lite',
            'models/gemini-2.0-flash'
        ]
        : [
            'models/gemini-3.5-flash-lite',
            'models/gemini-3.5-flash',
            'models/gemini-3.0-flash',
            'models/gemini-2.5-flash-lite',
            'models/gemini-2.0-flash'
        ];

    const ordered = [];
    for (const p of priority) {
        if (available.includes(p)) ordered.push(p);
    }
    for (const m of available) {
        if ((m.includes('flash') || m.includes('pro')) && !ordered.includes(m)) {
            ordered.push(m);
        }
    }
    if (!ordered.length && available.length) ordered.push(available[0]);
    if (!ordered.length) ordered.push('models/gemini-3.5-flash-lite');

    return ordered;
}

function preprocessStickerImage(file) {
    return new Promise((resolve) => {
        const img = new Image();
        const previewUrl = URL.createObjectURL(file);

        img.onload = () => {
            const maxDim = 1600;
            const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
            const w = Math.round(img.width * scale);
            const h = Math.round(img.height * scale);

            const origCanvas = document.createElement('canvas');
            origCanvas.width = w;
            origCanvas.height = h;
            const oCtx = origCanvas.getContext('2d', { willReadFrequently: true });
            oCtx.drawImage(img, 0, 0, w, h);

            let qrText = null;
            try {
                const origData = oCtx.getImageData(0, 0, w, h);
                const c1 = window.jsQR(origData.data, w, h);
                if (c1 && c1.data) qrText = c1.data.trim();
            } catch (_) {}

            const enhCanvas = document.createElement('canvas');
            enhCanvas.width = w;
            enhCanvas.height = h;
            const eCtx = enhCanvas.getContext('2d', { willReadFrequently: true });
            eCtx.drawImage(img, 0, 0, w, h);

            const imgData = eCtx.getImageData(0, 0, w, h);
            const d = imgData.data;

            let minL = 255, maxL = 0;
            for (let i = 0; i < d.length; i += 4) {
                const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
                if (lum < minL) minL = lum;
                if (lum > maxL) maxL = lum;
            }
            const range = Math.max(1, maxL - minL);
            const contrastFactor = 1.65;

            for (let i = 0; i < d.length; i += 4) {
                let lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
                lum = ((lum - minL) / range) * 255;
                lum = (lum - 128) * contrastFactor + 128;
                lum = Math.max(0, Math.min(255, lum));
                d[i] = d[i + 1] = d[i + 2] = lum;
            }
            eCtx.putImageData(imgData, 0, 0);

            if (!qrText) {
                try {
                    const enhData = eCtx.getImageData(0, 0, w, h);
                    const c2 = window.jsQR(enhData.data, w, h);
                    if (c2 && c2.data) qrText = c2.data.trim();
                } catch (_) {}
            }

            const origBase64 = origCanvas.toDataURL('image/jpeg', 0.92).split(',')[1];
            const enhancedBase64 = enhCanvas.toDataURL('image/jpeg', 0.92).split(',')[1];

            resolve({ qrText, previewUrl, origBase64, enhancedBase64 });
        };

        img.onerror = () => resolve({ qrText: null, previewUrl, origBase64: null, enhancedBase64: null });
        img.src = previewUrl;
    });
}

async function callGeminiVision({ origBase64, enhancedBase64, qrText, isDeepMode }) {
    const candidates = await getModelsForMode(isDeepMode);

    const fastPrompt = `أنت نظام استخراج بيانات شحنات لشركة الوسام إكسبريس (Al-Wisam Express).
استخرج الحقول التالية حرفياً من صورة الستيكر:
- tracking_number: رقم التتبع الرئيسي (مثلاً 19134-26-12-1796286109704 أو BGD154-01-31-2066879)
- pkg_code: رمز الطرد الفرعي أسفل الـ QR إن وجد (مثلاً ...-PKG-01)، وإلا اتركه فارغاً
- client_code: رقم/كود العميل (مثلاً 19134 أو BGD154)
- client_name: اسم العميل بالعربية كما هو مكتوب
- shipment_date: تاريخ الشحنة
- cbm: الحجم الكلي كرقم عشري فقط بدون كلمة CBM
- weight_kg: الوزن المحتسب/الكلي كرقم عشري فقط بدون كلمة kg
- shipping_type: نوع الشحن (جوي / بحري / إلخ)
- pkg_sequence: تسلسل الطرد (مثلاً 1/6 أو 1/1)
- goods_type: نوع الشحنة/البضاعة
- packaging_type: اختر واحداً فقط من: "كيس", "كرتون", "طرد صغير", "راجع"
- is_damaged: true إذا كان الستيكر تالفاً أو ممزقاً أو مغطى بلاصق يخفي جزءاً من رقم التتبع أو البيانات، وإلا false.
${qrText ? `معلومة مؤكدة من قارئ QR: ${qrText}` : ''}
أرجع JSON نقي فقط بدون أي نص إضافي.`;

    const deepForensicPrompt = `أنت خبير فحص جنائي للصور (Forensic OCR Specialist) مختص بستيكرات شركة "الوسام إكسبريس" (Al-Wisam Express / Alwessam Logistic).
لديك صورتان لنفس الستيكر التالف/المغطى باللاصق: الأولى هي الصورة الأصلية، والثانية هي نسخة عالية التباين لإظهار النصوص الباهتة تحت اللاصق.
خذ كامل وقتك في فحص كل بكسل بدقة واتبع هذه القواعد الاستخباراتية لإعادة بناء البيانات:
1. رقم التتبع (tracking_number) في ستيكرات الوسام يتكرر في 3 أماكن:
   - في أعلى الستيكر.
   - أسفل الباركود الطولي (1D Barcode).
   - أسفل مربع الـ QR Code.
   قارن بين الأماكن الثلاثة معاً؛ إذا كان جزء مغطى باللاصق في الأعلى فقد يكون ظاهراً أسفل الباركود أو أسفل الـ QR! ادمج الأجزاء المرئية لتكوين الرقم الكامل.
2. صيغة رقم التتبع غالباً تبدأ بكود العميل متبوعاً بجزء من التاريخ ثم أرقام (مثلاً: BGD1942-08-25-... أو 19134-26-12-...). استخدم كود العميل والتاريخ لمساعدتك في التحقق من البداية.
3. إذا بقي جزء مستحيل القراءة تماماً من رقم التتبع، ضع الأجزاء المؤكدة وضع "?" مكان الحرف المفقود فقط (ولا تخترع أرقاماً عشوائية).
4. استخرج بقية الحقول بدقة من كلتا الصورتين:
   - tracking_number, pkg_code, client_code, client_name, shipment_date, cbm (رقم عشري فقط), weight_kg (رقم عشري فقط), shipping_type, pkg_sequence, goods_type, packaging_type ("كيس"|"كرتون"|"طرد صغير"|"راجع").
   - recovery_note: ملاحظة قصيرة بالعربية تصف حالة الستيكر أو الأجزاء التي تم ترميمها.
${qrText ? `معلومة مؤكدة من قارئ QR: ${qrText}` : ''}
أرجع JSON نقي فقط بدون أي نص إضافي.`;

    const parts = [
        { text: isDeepMode ? deepForensicPrompt : fastPrompt },
        { inline_data: { mime_type: 'image/jpeg', data: origBase64 } }
    ];

    if (isDeepMode && enhancedBase64) {
        parts.push({ inline_data: { mime_type: 'image/jpeg', data: enhancedBase64 } });
    }

    let lastError = '';

    for (const modelName of candidates) {
        for (let attempt = 1; attempt <= 2; attempt++) {
            const url = `https://generativelanguage.googleapis.com/v1beta/${modelName}:generateContent?key=${encodeURIComponent(geminiApiKey)}`;
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{ parts }],
                    generationConfig: {
                        temperature: 0,
                        response_mime_type: "application/json"
                    }
                })
            });

            const data = await res.json();
            if (res.ok) {
                if (isDeepMode) cachedDeepModel = modelName;
                else cachedFastModel = modelName;

                const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
                const cleaned = rawText.replace(/```json|```/g, '').trim();
                return JSON.parse(cleaned);
            }

            lastError = data.error?.message || `HTTP ${res.status} (${modelName})`;
            if ((res.status === 503 || res.status === 429) && attempt === 1) {
                await sleep(2500);
                continue;
            }
            if (isDeepMode) cachedDeepModel = null;
            else cachedFastModel = null;
            break;
        }
    }

    throw new Error(lastError || 'فشل الاتصال بموديلات Gemini');
}

function needsDeepRecovery(aiData, qrText) {
    if (!aiData) return true;
    const trk = String(qrText || aiData.tracking_number || '').trim();
    const hasMissingTracking = !trk || trk.length < 8 || trk.includes('?');
    const hasMissingClient = !aiData.client_code && !aiData.client_name;
    const isMarkedDamaged = aiData.is_damaged === true;
    return hasMissingTracking || hasMissingClient || isMarkedDamaged;
}

async function processSingleStickerFile(file, shelfId, statusCallback = null, forceDeepMode = false) {
    const { qrText, previewUrl, origBase64, enhancedBase64 } = await preprocessStickerImage(file);
    if (!origBase64) {
        return { ok: false, previewUrl, file, shelfId, reason: 'تعذر قراءة ملف الصورة', partial: {} };
    }

    let aiData = {};
    let usedDeepMode = forceDeepMode;

    try {
        if (forceDeepMode) {
            if (statusCallback) statusCallback('جاري الفحص الجنائي بالوضع العميق...');
            aiData = await callGeminiVision({ origBase64, enhancedBase64, qrText, isDeepMode: true });
        } else {
            aiData = await callGeminiVision({ origBase64, enhancedBase64, qrText, isDeepMode: false });

            if (needsDeepRecovery(aiData, qrText)) {
                usedDeepMode = true;
                if (statusCallback) statusCallback('صورة صعبة/تالفة — جاري التحليل الجنائي العميق (صورتان + تباين عالٍ)...');
                await sleep(500);
                const deepData = await callGeminiVision({ origBase64, enhancedBase64, qrText, isDeepMode: true });

                aiData = {
                    ...aiData,
                    ...Object.fromEntries(
                        Object.entries(deepData || {}).filter(([_, v]) => v !== null && v !== undefined && v !== '')
                    )
                };
            }
        }
    } catch (err) {
        return {
            ok: false,
            previewUrl,
            file,
            shelfId,
            reason: `فشل التحليل الذكي: ${err.message}`,
            partial: { tracking_number: qrText || '', pkg_code: qrText || '' }
        };
    }

    const tracking = String(qrText || aiData.tracking_number || '').trim().toUpperCase();
    const seqStr = String(aiData.pkg_sequence || '1/1').trim();
    const seq = parseSequence(seqStr);
    const pkgCode = tracking ? buildUniquePkgCode(tracking, aiData.pkg_code, seq) : '';

    const record = {
        tracking_number: tracking,
        pkg_code: pkgCode,
        client_code: String(aiData.client_code || '').trim(),
        client_name: String(aiData.client_name || '').trim(),
        shipment_date: String(aiData.shipment_date || '').trim(),
        pkg_sequence: seqStr,
        pkg_index: seq.index,
        pkg_total: seq.total,
        weight_kg: parseFloat(aiData.weight_kg) || 0,
        cbm: parseFloat(aiData.cbm) || 0,
        shipping_type: String(aiData.shipping_type || '').trim(),
        goods_type: String(aiData.goods_type || '').trim(),
        packaging_type: ['كيس', 'كرتون', 'طرد صغير', 'راجع'].includes(aiData.packaging_type) ? aiData.packaging_type : 'كيس',
        notes: usedDeepMode
            ? `أُدخلت بالوضع العميق${aiData.recovery_note ? ` — ${aiData.recovery_note}` : ''}`
            : '',
        shelf_id: shelfId,
        status: 'in_warehouse'
    };

    if (!tracking || tracking.includes('?')) {
        return {
            ok: false,
            previewUrl,
            file,
            shelfId,
            reason: tracking.includes('?')
                ? `ستيكر تالف: تم استخراج جزء من الرقم (${tracking}) — يمكنك إكماله أو حفظه كغير معلوم`
                : 'طرد غير معلوم: لم يُعثر على رقم تتبع — يمكنك الضغط على "حفظ كطرد غير معلوم"',
            partial: record
        };
    }

    const saveRes = await saveShipmentToDB(record);
    if (!saveRes.ok) {
        return {
            ok: false,
            previewUrl,
            file,
            shelfId,
            reason: saveRes.reason,
            partial: record
        };
    }

    return { ok: true, pkgCode, usedDeepMode };
}

function updateFailedBadge() {
    const badge = document.getElementById('failed-count-badge');
    if (failedQueue.length > 0) {
        badge.textContent = failedQueue.length;
        badge.classList.remove('hidden');
    } else {
        badge.classList.add('hidden');
    }
}

const aiImageInput = document.getElementById('ai-image-input');
aiImageInput.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files);
    if (!files.length) return;
    if (!geminiApiKey) {
        showToast('أدخل مفتاح Gemini API أولاً من الإعدادات', 'error');
        aiImageInput.value = '';
        return;
    }

    let successCount = 0;
    let deepCount = 0;
    let failCount = 0;
    const targetShelf = currentShelfId;

    for (let i = 0; i < files.length; i++) {
        aiStatus.textContent = `جاري تحليل الصورة ${i + 1} من ${files.length}...`;
        const res = await processSingleStickerFile(files[i], targetShelf, (deepMsg) => {
            aiStatus.textContent = `صورة ${i + 1}/${files.length}: ${deepMsg}`;
        }, false);

        if (res.ok) {
            successCount++;
            if (res.usedDeepMode) deepCount++;
        } else {
            failCount++;
            const failedItem = {
                id: Date.now().toString() + Math.random().toString(36).slice(2, 6),
                file: res.file,
                fileName: files[i].name,
                previewUrl: res.previewUrl,
                shelfId: res.shelfId,
                reason: res.reason,
                partial: res.partial || {},
                time: new Date().toISOString()
            };
            failedQueue.unshift(failedItem);
            await saveFailedItemToDB(failedItem);
        }

        if (i < files.length - 1) await sleep(600);
    }

    updateFailedBadge();
    aiImageInput.value = '';
    aiStatus.textContent = `اكتمل: ${successCount} ناجحة${deepCount ? ` (${deepCount} بالوضع العميق)` : ''} | ${failCount} فاشلة`;
    showToast(
        `تم حفظ ${successCount} طرد تلقائياً${failCount > 0 ? ` (${failCount} في خانة الفاشلة)` : ''}`,
        failCount > 0 && successCount === 0 ? 'error' : 'success'
    );
});

const failedModal = document.getElementById('failed-modal');
const failedList = document.getElementById('failed-list');

function renderFailedList() {
    failedList.innerHTML = failedQueue.length ? '' : '<div class="empty-msg">لا توجد شحنات فاشلة حالياً</div>';
    failedQueue.forEach(item => {
        const p = item.partial || {};
        const card = document.createElement('div');
        card.className = 'failed-card';
        card.dataset.fid = item.id;
        card.innerHTML = `
            <img src="${item.previewUrl}" class="failed-thumb" alt="${item.fileName}">
            <div class="failed-info">
                <div class="shipment-top-row">
                    <strong>${item.fileName}</strong>
                    <span class="badge">الطابق المستهدف: ${item.shelfId}</span>
                </div>
                <div class="failed-reason">السبب: ${item.reason}</div>
                <div class="failed-edit-grid">
                    <input type="text" class="f-tracking" placeholder="رقم التتبع" value="${p.tracking_number || ''}">
                    <input type="text" class="f-pkg" placeholder="رمز الطرد (PKG)" value="${p.pkg_code || ''}">
                    <input type="text" class="f-seq" placeholder="التسلسل (مثلاً 3/6)" value="${p.pkg_sequence || '1/1'}">
                    <input type="text" class="f-client" placeholder="اسم العميل" value="${p.client_name || ''}">
                    <input type="text" class="f-ccode" placeholder="كود العميل" value="${p.client_code || ''}">
                    <input type="number" step="0.001" class="f-weight" placeholder="الوزن kg" value="${p.weight_kg || ''}">
                    <input type="number" step="0.0001" class="f-cbm" placeholder="الحجم CBM" value="${p.cbm || ''}">
                </div>
                <div class="failed-actions">
                    <button class="btn btn-primary" data-faction="retry" data-fid="${item.id}">إعادة المحاولة بالوضع العميق</button>
                    <button class="btn btn-success" data-faction="save" data-fid="${item.id}">حفظ البيانات يدوياً</button>
                    <button class="btn btn-returned" data-faction="returned" data-fid="${item.id}">راجع</button>
                    <button class="btn btn-unknown" data-faction="unknown" data-fid="${item.id}">حفظ كطرد غير معلوم</button>
                    <button class="btn btn-danger" data-faction="remove" data-fid="${item.id}">حذف</button>
                </div>
            </div>
        `;
        failedList.appendChild(card);
    });
}

document.getElementById('open-failed-btn').addEventListener('click', () => {
    renderFailedList();
    failedModal.classList.remove('hidden');
});
document.getElementById('close-failed-modal').addEventListener('click', () => failedModal.classList.add('hidden'));

failedList.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-faction]');
    if (!btn) return;
    const { faction, fid } = btn.dataset;
    const idx = failedQueue.findIndex(f => f.id === fid);
    if (idx === -1) return;
    const item = failedQueue[idx];

    if (faction === 'remove') {
        failedQueue.splice(idx, 1);
        await deleteFailedItemFromDB(item.id);
        updateFailedBadge();
        renderFailedList();
    } else if (faction === 'retry') {
        btn.disabled = true;
        btn.textContent = 'جاري الفحص العميق...';
        const res = await processSingleStickerFile(item.file, item.shelfId, null, true);
        if (res.ok) {
            failedQueue.splice(idx, 1);
            await deleteFailedItemFromDB(item.id);
            showToast(`نجح الفحص العميق وتم حفظ ${res.pkgCode} (أُدخلت بالوضع العميق)`, 'success');
        } else {
            item.reason = res.reason;
            item.partial = res.partial || item.partial;
            await saveFailedItemToDB(item);
            showToast(`لم يكتمل الرقم: ${res.reason}`, 'warning');
        }
        updateFailedBadge();
        renderFailedList();
    } else if (faction === 'returned') {
        const card = btn.closest('.failed-card');
        const enteredTracking = card.querySelector('.f-tracking').value.trim().toUpperCase();
        const seqStr = card.querySelector('.f-seq').value.trim() || '1/1';
        const seq = parseSequence(seqStr);
        const enteredPkg = card.querySelector('.f-pkg').value.trim().toUpperCase();

        // نافذة عصرية لإدخال سبب الإرجاع (اختياري)
        const returnReason = await openCustomDialog({
            title: 'تسجيل طرد راجع للمخزن',
            message: 'أدخل سبب إرجاع الطرد بعد التسليم (اختياري — يمكنك تركه فارغاً والضغط على تأكيد):',
            type: 'warning',
            mode: 'input',
            defaultValue: '',
            placeholder: 'مثلاً: العميل لم يرد / عنوان خاطئ / طلب تبديل...',
            confirmText: 'حفظ كراجع',
            cancelText: 'إلغاء'
        });

        if (returnReason === null) return; // المستخدم ضغط إلغاء

        const tracking = enteredTracking || generateReturnedCode(item.shelfId);
        const pkgCode = enteredTracking ? buildUniquePkgCode(tracking, enteredPkg, seq) : tracking;
        const returnNote = `راجع للمخزن (تم تسليمه وعاد)${returnReason ? ` — السبب: ${returnReason}` : ''}`;

        // 1. إذا كان الطرد موجوداً في الأرشيف (مُسلّم سابقاً) نعيده للمخزن ونحدّث حالته إلى راجع
        const archivedMatch = archive.find(a =>
            (a.pkg_code || '').toUpperCase() === pkgCode ||
            (a.tracking_number || '').toUpperCase() === tracking
        );

        if (archivedMatch) {
            const { error } = await supabaseClient
                .from('shipments')
                .update({
                    status: 'in_warehouse',
                    delivered_at: null,
                    shelf_id: item.shelfId,
                    packaging_type: 'راجع',
                    notes: returnNote
                })
                .eq('id', archivedMatch.id);

            if (error) {
                showToast(`خطأ في تحديث الطرد الراجع: ${error.message}`, 'error');
                return;
            }

            await logAudit('استرجاع', {
                tracking_number: archivedMatch.tracking_number,
                pkg_code: archivedMatch.pkg_code,
                client_code: archivedMatch.client_code,
                client_name: archivedMatch.client_name,
                to_shelf: item.shelfId,
                details: returnNote
            });

            failedQueue.splice(idx, 1);
            await deleteFailedItemFromDB(item.id);
            updateFailedBadge();
            renderFailedList();
            showToast(`تم تسجيل الطرد (${archivedMatch.pkg_code}) كراجع في الطابق ${item.shelfId}`, 'success');
            await fetchAllData();
            return;
        }

        // 2. إذا كان موجوداً حالياً في المخزن نحدّثه إلى راجع في الطابق المستهدف
        const existingInWarehouse = shipments.find(s => (s.pkg_code || '').toUpperCase() === pkgCode);
        if (existingInWarehouse) {
            const { error } = await supabaseClient
                .from('shipments')
                .update({
                    shelf_id: item.shelfId,
                    packaging_type: 'راجع',
                    notes: returnNote
                })
                .eq('id', existingInWarehouse.id);

            if (error) {
                showToast(`خطأ في تحديث الطرد الراجع: ${error.message}`, 'error');
                return;
            }

            await logAudit('تعديل', {
                tracking_number: existingInWarehouse.tracking_number,
                pkg_code: existingInWarehouse.pkg_code,
                client_code: existingInWarehouse.client_code,
                client_name: existingInWarehouse.client_name,
                from_shelf: existingInWarehouse.shelf_id,
                to_shelf: item.shelfId,
                details: returnNote
            });

            failedQueue.splice(idx, 1);
            await deleteFailedItemFromDB(item.id);
            updateFailedBadge();
            renderFailedList();
            showToast(`تم تحديث الطرد (${existingInWarehouse.pkg_code}) كراجع في الطابق ${item.shelfId}`, 'success');
            await fetchAllData();
            return;
        }

        // 3. إذا كان طرداً جديداً غير مسجل مسبقاً نضيفه مباشرة كراجع
        const saveRes = await saveShipmentToDB({
            tracking_number: tracking,
            pkg_code: pkgCode,
            client_name: card.querySelector('.f-client').value.trim() || 'طرد راجع',
            client_code: card.querySelector('.f-ccode').value.trim(),
            weight_kg: parseFloat(card.querySelector('.f-weight').value) || 0,
            cbm: parseFloat(card.querySelector('.f-cbm').value) || 0,
            pkg_sequence: seqStr,
            pkg_index: seq.index,
            pkg_total: seq.total,
            packaging_type: 'راجع',
            notes: returnNote,
            shelf_id: item.shelfId,
            status: 'in_warehouse'
        });

        if (saveRes.ok) {
            failedQueue.splice(idx, 1);
            await deleteFailedItemFromDB(item.id);
            updateFailedBadge();
            renderFailedList();
            showToast(`تم حفظ الطرد كراجع (${pkgCode}) في الطابق ${item.shelfId}`, 'success');
        } else {
            item.reason = saveRes.reason;
            await saveFailedItemToDB(item);
            renderFailedList();
        }
    } else if (faction === 'unknown') {
        const card = btn.closest('.failed-card');
        const enteredTracking = card.querySelector('.f-tracking').value.trim().toUpperCase();
        const enteredPkg = card.querySelector('.f-pkg').value.trim().toUpperCase();

        const checkCode = enteredPkg || enteredTracking;
        if (checkCode && !checkCode.startsWith('UNKNOWN-')) {
            const dup = shipments.find(s =>
                (s.pkg_code || '').toUpperCase() === checkCode ||
                (s.tracking_number || '').toUpperCase() === checkCode
            );
            if (dup) {
                showToast(`هذا الطرد مكرر وموجود مسبقاً في الطابق ${dup.shelf_id} — لا يمكن إضافته كغير معلوم`, 'error');
                return;
            }
        }

        const fp = getFileFingerprint(item.file, item.shelfId);
        if (fp && savedUnknownFingerprints.has(fp)) {
            showToast('هذه الصورة أُضيفت مسبقاً كطرد غير معلوم — لا يمكن تكرارها', 'error');
            return;
        }

        const unknownCode = generateUnknownCode(item.shelfId);
        const saveRes = await saveShipmentToDB({
            tracking_number: unknownCode,
            pkg_code: unknownCode,
            client_name: card.querySelector('.f-client').value.trim() || 'طرد غير معلوم',
            client_code: card.querySelector('.f-ccode').value.trim() || 'غير معلوم',
            weight_kg: parseFloat(card.querySelector('.f-weight').value) || 0,
            cbm: parseFloat(card.querySelector('.f-cbm').value) || 0,
            pkg_sequence: card.querySelector('.f-seq').value.trim() || '1/1',
            pkg_index: 1,
            pkg_total: 1,
            packaging_type: item.partial?.packaging_type || 'كيس',
            notes: `طرد غير معلوم (${item.fileName})`,
            shelf_id: item.shelfId,
            status: 'in_warehouse'
        });

        if (saveRes.ok) {
            if (fp) {
                savedUnknownFingerprints.add(fp);
                persistUnknownFingerprints();
            }
            failedQueue.splice(idx, 1);
            await deleteFailedItemFromDB(item.id);
            updateFailedBadge();
            renderFailedList();
            showToast(`تم حفظ الطرد كغير معلوم (${unknownCode}) في الطابق ${item.shelfId}`, 'success');
        } else {
            item.reason = saveRes.reason;
            await saveFailedItemToDB(item);
            renderFailedList();
        }
    } else if (faction === 'save') {
        const card = btn.closest('.failed-card');
        const tracking = card.querySelector('.f-tracking').value.trim().toUpperCase();
        const seqStr = card.querySelector('.f-seq').value.trim() || '1/1';
        const seq = parseSequence(seqStr);
        const pkgCode = buildUniquePkgCode(tracking, card.querySelector('.f-pkg').value.trim(), seq);
        if (!tracking) {
            showToast('أدخل رقم التتبع أو اضغط "حفظ كطرد غير معلوم"', 'error');
            return;
        }
        const saveRes = await saveShipmentToDB({
            tracking_number: tracking,
            pkg_code: pkgCode,
            client_name: card.querySelector('.f-client').value.trim(),
            client_code: card.querySelector('.f-ccode').value.trim(),
            weight_kg: parseFloat(card.querySelector('.f-weight').value) || 0,
            cbm: parseFloat(card.querySelector('.f-cbm').value) || 0,
            pkg_sequence: seqStr,
            pkg_index: seq.index,
            pkg_total: seq.total,
            packaging_type: 'كيس',
            notes: 'أُدخلت يدوياً من قائمة الفاشلة',
            shelf_id: item.shelfId,
            status: 'in_warehouse'
        });
        if (saveRes.ok) {
            failedQueue.splice(idx, 1);
            await deleteFailedItemFromDB(item.id);
            updateFailedBadge();
            renderFailedList();
            showToast(`تم الحفظ اليدوي للطرد ${pkgCode}`, 'success');
        } else {
            item.reason = saveRes.reason;
            await saveFailedItemToDB(item);
            renderFailedList();
        }
    }
});

document.getElementById('retry-all-failed-btn').addEventListener('click', async () => {
    if (!failedQueue.length) return;
    const copy = [...failedQueue];
    let okCount = 0;
    for (const item of copy) {
        const res = await processSingleStickerFile(item.file, item.shelfId, null, true);
        const idx = failedQueue.findIndex(f => f.id === item.id);
        if (res.ok && idx !== -1) {
            failedQueue.splice(idx, 1);
            await deleteFailedItemFromDB(item.id);
            okCount++;
        } else if (idx !== -1) {
            failedQueue[idx].reason = res.reason;
            failedQueue[idx].partial = res.partial || failedQueue[idx].partial;
            await saveFailedItemToDB(failedQueue[idx]);
        }
        await sleep(800);
    }
    updateFailedBadge();
    renderFailedList();
    showToast(`تمت إعادة المحاولة بالوضع العميق: نجح ${okCount} من ${copy.length}`, okCount > 0 ? 'success' : 'warning');
});

document.getElementById('clear-all-failed-btn').addEventListener('click', async () => {
    if (!failedQueue.length) return;
    const ok = await openCustomDialog({
        title: 'مسح قائمة الشحنات الفاشلة',
        message: 'هل تريد مسح جميع الصور الموجودة في قائمة الشحنات الفاشلة؟',
        type: 'danger',
        confirmText: 'نعم، مسح الكل',
        cancelText: 'إلغاء'
    });
    if (!ok) return;
    failedQueue = [];
    await clearFailedDB();
    updateFailedBadge();
    renderFailedList();
    showToast('تم مسح القائمة', 'warning');
});

// ==========================================
// 9. البحث الذكي + بطاقة ملخص العميل + رسم المسار الـ 3D
// ==========================================
const searchInput = document.getElementById('search-input');
const clientCard = document.getElementById('client-summary-card');
let currentClientItems = [];

function resetHighlights() {
    highlightedShelves.clear();
    applyShelfColors();
    clearPickingPath();
}

searchInput.addEventListener('input', () => {
    const q = searchInput.value.trim().toLowerCase();
    resetHighlights();
    clientCard.classList.add('hidden');
    if (!q) return;

    const matchedItems = shipments.filter(s =>
        (s.tracking_number && s.tracking_number.toLowerCase().includes(q)) ||
        (s.pkg_code && s.pkg_code.toLowerCase().includes(q)) ||
        (s.client_code && s.client_code.toLowerCase().includes(q)) ||
        (s.client_name && s.client_name.toLowerCase().includes(q)) ||
        (s.shelf_id && s.shelf_id.toLowerCase() === q)
    );

    let firstShelf = null;
    if (ALL_SHELVES.map(x => x.toLowerCase()).includes(q)) {
        const exactShelf = q.toUpperCase();
        highlightedShelves.add(exactShelf);
        firstShelf = exactShelf;
    }

    matchedItems.forEach(item => {
        highlightedShelves.add(item.shelf_id);
        if (!firstShelf) firstShelf = item.shelf_id;
    });

    highlightedShelves.forEach(shelfId => {
        const entry = shelfRegistry.get(shelfId);
        if (entry) {
            entry.material.color.setHex(0x22c55e);
            entry.material.emissive.setHex(0x16a34a);
        }
    });

    const targetShelves = [...highlightedShelves];
    if (targetShelves.length > 0) {
        drawPickingPath(targetShelves);
        if (targetShelves.length > 1) {
            flyCameraTo(CAMERA_VIEWS.overview.pos, CAMERA_VIEWS.overview.target);
        } else if (firstShelf) {
            focusOnShelf(firstShelf);
        }
    }

    if (matchedItems.length > 0) {
        currentClientItems = matchedItems;
        const first = matchedItems[0];
        const totals = calculateUniqueTotals(matchedItems);
        const shelves = [...new Set(matchedItems.map(s => s.shelf_id))];

        document.getElementById('client-card-name').textContent = first.client_name || 'نتائج البحث';
        document.getElementById('client-card-code').textContent = first.client_code ? `كود: ${first.client_code}` : `${matchedItems.length} طرد مطابق`;
        document.getElementById('client-card-count').textContent = matchedItems.length;
        document.getElementById('client-card-weight').textContent = `${totals.totalWeight.toFixed(2)} kg`;
        document.getElementById('client-card-cbm').textContent = `${totals.totalCbm.toFixed(4)} CBM`;

        const shelvesEl = document.getElementById('client-card-shelves');
        shelvesEl.innerHTML = '';
        shelves.forEach(sh => {
            const pill = document.createElement('button');
            pill.className = 'shelf-pill';
            pill.textContent = sh;
            pill.onclick = () => { focusOnShelf(sh); openShelfDrawer(sh); };
            shelvesEl.appendChild(pill);
        });

        document.getElementById('path-info-bar').textContent =
            `مسار التجميع 3D مفعّل (${shelves.length} ${shelves.length === 1 ? 'طابق' : 'طوابق'}) من الباب الرئيسي`;

        clientCard.classList.remove('hidden');
    }
});

document.getElementById('clear-search-btn').addEventListener('click', () => {
    searchInput.value = '';
    searchInput.dispatchEvent(new Event('input'));
});
document.getElementById('close-client-card').addEventListener('click', () => clientCard.classList.add('hidden'));
document.getElementById('client-whatsapp-btn').addEventListener('click', () => {
    if (!currentClientItems.length) return;
    copyWhatsAppMessage(currentClientItems, currentClientItems[0].client_name, currentClientItems[0].client_code);
});

document.getElementById('aging-alert-badge').addEventListener('click', () => {
    resetHighlights();
    let first = null;
    shipments.filter(s => isAging(s.created_at)).forEach(s => {
        highlightedShelves.add(s.shelf_id);
        const entry = shelfRegistry.get(s.shelf_id);
        if (entry) {
            entry.material.color.setHex(0xdc2626);
            entry.material.emissive.setHex(0x991b1b);
        }
        if (!first) first = s.shelf_id;
    });
    if (highlightedShelves.size > 0) drawPickingPath([...highlightedShelves]);
    if (first) focusOnShelf(first);
});

// ==========================================
// 10. سجل الحركات المفصّل + الأرشيف المفصّل + Excel احترافي + مساحة قاعدة البيانات
// ==========================================
function calcDaysInWarehouse(startIso, endIso = null) {
    if (!startIso) return '-';
    const start = new Date(startIso).getTime();
    const end = endIso ? new Date(endIso).getTime() : Date.now();
    const days = Math.max(0, Math.floor((end - start) / (1000 * 60 * 60 * 24)));
    return days === 0 ? 'أقل من يوم' : `${days} يوم`;
}

function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 KB';
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// دالة إنشاء ملف Excel احترافي (ExcelJS) بخطوط وألوان وحدود واتجاه RTL وإجماليات
async function exportProfessionalExcel({ filename, sheetName, title, subtitle, columns, rows, summaryRow = null }) {
    if (!window.ExcelJS) {
        showToast('مكتبة ExcelJS غير محمّلة — تحقق من الإنترنت', 'error');
        return;
    }

    const wb = new window.ExcelJS.Workbook();
    wb.creator = 'المخزن الذكي 3D — الوسام إكسبريس';
    wb.created = new Date();

    const ws = wb.addWorksheet(sheetName, {
        views: [{ rightToLeft: true, state: 'frozen', ySplit: 4 }]
    });

    const colCount = columns.length;
    ws.columns = columns.map(c => ({ key: c.key, width: c.width || 18 }));

    // الصف 1: العنوان الرئيسي
    ws.mergeCells(1, 1, 1, colCount);
    const titleCell = ws.getCell(1, 1);
    titleCell.value = title;
    titleCell.font = { name: 'Tahoma', size: 15, bold: true, color: { argb: 'FFFFFFFF' } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
    titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
    ws.getRow(1).height = 34;

    // الصف 2: العنوان الفرعي وتاريخ التصدير
    ws.mergeCells(2, 1, 2, colCount);
    const subCell = ws.getCell(2, 1);
    subCell.value = subtitle;
    subCell.font = { name: 'Tahoma', size: 10, italic: true, color: { argb: 'FF1E40AF' } };
    subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
    subCell.alignment = { vertical: 'middle', horizontal: 'center' };
    ws.getRow(2).height = 22;

    // الصف 3: فاصل فارغ أنيق
    ws.getRow(3).height = 8;

    // الصف 4: ترويسة الأعمدة
    const headerRow = ws.getRow(4);
    headerRow.height = 28;
    columns.forEach((col, i) => {
        const cell = headerRow.getCell(i + 1);
        cell.value = col.header;
        cell.font = { name: 'Tahoma', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        cell.border = {
            top: { style: 'thin', color: { argb: 'FF1D4ED8' } },
            bottom: { style: 'medium', color: { argb: 'FF1E3A8A' } },
            left: { style: 'thin', color: { argb: 'FF93C5FD' } },
            right: { style: 'thin', color: { argb: 'FF93C5FD' } }
        };
    });

    // تفعيل الفلتر التلقائي على الترويسة
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: colCount } };

    // صفوف البيانات مع تلوين متبادل (Zebra Striping)
    rows.forEach((rowData, idx) => {
        const r = ws.addRow(rowData);
        r.height = 24;
        const isEven = idx % 2 === 1;
        r.eachCell({ includeEmpty: true }, (cell, colNumber) => {
            cell.font = { name: 'Tahoma', size: 10, color: { argb: 'FF0F172A' } };
            cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
            if (isEven) {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
            }
            cell.border = {
                top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
            };
        });
    });

    // صف الإجماليات في الأسفل إن وجد
    if (summaryRow) {
        const sr = ws.addRow(summaryRow);
        sr.height = 28;
        sr.eachCell({ includeEmpty: true }, (cell) => {
            cell.font = { name: 'Tahoma', size: 11, bold: true, color: { argb: 'FF065F46' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };
            cell.alignment = { vertical: 'middle', horizontal: 'center' };
            cell.border = {
                top: { style: 'medium', color: { argb: 'FF16A34A' } },
                bottom: { style: 'medium', color: { argb: 'FF16A34A' } },
                left: { style: 'thin', color: { argb: 'FF86EFAC' } },
                right: { style: 'thin', color: { argb: 'FF86EFAC' } }
            };
        });
    }

    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

// --- دوال مساعدة لفلترة التاريخ واستخراج اسم الموظف ---
function matchesDateFilter(isoDate, mode, fromVal, toVal) {
    if (!mode || mode === 'all') return true;
    if (!isoDate) return false;

    const d = new Date(isoDate);
    const now = new Date();

    if (mode === 'today') {
        return d.getFullYear() === now.getFullYear() &&
               d.getMonth() === now.getMonth() &&
               d.getDate() === now.getDate();
    }
    if (mode === 'week') {
        const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        return d >= weekAgo;
    }
    if (mode === 'month') {
        const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        return d >= monthAgo;
    }
    if (mode === 'year') {
        const yearAgo = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
        return d >= yearAgo;
    }
    if (mode === 'custom') {
        if (fromVal) {
            const fromDate = new Date(fromVal + 'T00:00:00');
            if (d < fromDate) return false;
        }
        if (toVal) {
            const toDate = new Date(toVal + 'T23:59:59');
            if (d > toDate) return false;
        }
        return true;
    }
    return true;
}

function extractActorInfo(details) {
    const text = String(details || '');
    const match = text.match(/—\s*بواسطة:\s*(.+)$/);
    if (match) {
        return {
            actor: match[1].trim(),
            cleanDetails: text.replace(/—\s*بواسطة:\s*.+$/, '').trim()
        };
    }
    return { actor: 'النظام', cleanDetails: text };
}

function getDeliveredByActor(item) {
    const log = auditLogs.find(l =>
        l.action_type === 'تسليم' &&
        ((l.pkg_code && l.pkg_code === item.pkg_code) ||
         (l.tracking_number && l.tracking_number === item.tracking_number))
    );
    return log ? extractActorInfo(log.details).actor : null;
}

// --- سجل الحركات الشامل (مع فلترة التاريخ وإبراز اسم الموظف) ---
const auditModal = document.getElementById('audit-modal');
const auditList = document.getElementById('audit-list');
const auditSearchInput = document.getElementById('audit-search-input');
const auditActionFilter = document.getElementById('audit-action-filter');
const auditDateFilter = document.getElementById('audit-date-filter');
const auditCustomDates = document.getElementById('audit-custom-dates');
const auditDateFrom = document.getElementById('audit-date-from');
const auditDateTo = document.getElementById('audit-date-to');

function getFilteredAuditLogs() {
    const q = auditSearchInput.value.trim().toLowerCase();
    const act = auditActionFilter.value;
    const dMode = auditDateFilter.value;
    const dFrom = auditDateFrom.value;
    const dTo = auditDateTo.value;

    return auditLogs.filter(l => {
        const matchAct = !act || l.action_type === act;
        const matchDate = matchesDateFilter(l.created_at, dMode, dFrom, dTo);
        const matchQ = !q ||
            (l.tracking_number && l.tracking_number.toLowerCase().includes(q)) ||
            (l.pkg_code && l.pkg_code.toLowerCase().includes(q)) ||
            (l.client_name && l.client_name.toLowerCase().includes(q)) ||
            (l.client_code && l.client_code.toLowerCase().includes(q)) ||
            (l.from_shelf && l.from_shelf.toLowerCase().includes(q)) ||
            (l.to_shelf && l.to_shelf.toLowerCase().includes(q)) ||
            (l.details && l.details.toLowerCase().includes(q));
        return matchAct && matchDate && matchQ;
    });
}

function renderAuditList() {
    const filtered = getFilteredAuditLogs();

    document.getElementById('audit-stat-total').textContent = filtered.length;
    document.getElementById('audit-stat-in').textContent = filtered.filter(l => l.action_type === 'إدخال').length;
    document.getElementById('audit-stat-del').textContent = filtered.filter(l => l.action_type === 'تسليم').length;
    document.getElementById('audit-stat-mod').textContent = filtered.filter(l => l.action_type === 'نقل' || l.action_type === 'تعديل').length;

    auditList.innerHTML = filtered.length ? '' : '<div class="empty-msg">لا توجد حركات مطابقة</div>';
    filtered.forEach(log => {
        const { actor, cleanDetails } = extractActorInfo(log.details);
        const el = document.createElement('div');
        el.className = 'audit-item';
        el.innerHTML = `
            <div class="audit-info">
                <div>
                    <span class="audit-tag tag-${log.action_type}">${log.action_type}</span>
                    <span class="badge-actor">👤 ${actor}</span>
                    <strong>${log.pkg_code || log.tracking_number || '-'}</strong>
                    ${log.client_name ? ` — <span style="color:#1e40af;font-weight:600">${log.client_name}</span>` : ''}
                    ${log.client_code ? ` <small style="color:#64748b">(${log.client_code})</small>` : ''}
                </div>
                <div class="audit-meta-chips">
                    ${log.tracking_number && log.tracking_number !== log.pkg_code ? `<span class="spec-chip">تتبع: ${log.tracking_number}</span>` : ''}
                    ${log.from_shelf ? `<span class="spec-chip">من طابق: ${log.from_shelf}</span>` : ''}
                    ${log.to_shelf ? `<span class="spec-chip">إلى طابق: ${log.to_shelf}</span>` : ''}
                </div>
                <div class="shipment-meta">${cleanDetails || '-'}</div>
            </div>
            <div class="audit-time">${formatDate(log.created_at)}</div>
        `;
        auditList.appendChild(el);
    });
}

document.getElementById('open-audit-btn').addEventListener('click', () => {
    renderAuditList();
    auditModal.classList.remove('hidden');
});
auditSearchInput.addEventListener('input', renderAuditList);
auditActionFilter.addEventListener('change', renderAuditList);
auditDateFilter.addEventListener('change', () => {
    auditCustomDates.classList.toggle('hidden', auditDateFilter.value !== 'custom');
    renderAuditList();
});
auditDateFrom.addEventListener('change', renderAuditList);
auditDateTo.addEventListener('change', renderAuditList);
document.getElementById('close-audit-modal').addEventListener('click', () => auditModal.classList.add('hidden'));

// --- أرشيف المُسلّمة (مع فلترة التاريخ واسم الموظف المُسلّم) ---
const archiveModal = document.getElementById('archive-modal');
const archiveList = document.getElementById('archive-list');
const archiveSearchInput = document.getElementById('archive-search-input');
const archiveDateFilter = document.getElementById('archive-date-filter');
const archiveCustomDates = document.getElementById('archive-custom-dates');
const archiveDateFrom = document.getElementById('archive-date-from');
const archiveDateTo = document.getElementById('archive-date-to');

function getFilteredArchive() {
    const q = archiveSearchInput.value.trim().toLowerCase();
    const dMode = archiveDateFilter.value;
    const dFrom = archiveDateFrom.value;
    const dTo = archiveDateTo.value;

    return archive.filter(a => {
        const matchDate = matchesDateFilter(a.delivered_at || a.created_at, dMode, dFrom, dTo);
        const matchQ = !q ||
            (a.tracking_number && a.tracking_number.toLowerCase().includes(q)) ||
            (a.pkg_code && a.pkg_code.toLowerCase().includes(q)) ||
            (a.client_name && a.client_name.toLowerCase().includes(q)) ||
            (a.client_code && a.client_code.toLowerCase().includes(q)) ||
            (a.shelf_id && a.shelf_id.toLowerCase().includes(q));
        return matchDate && matchQ;
    });
}

function renderArchiveList() {
    const filtered = getFilteredArchive();
    const totals = calculateUniqueTotals(filtered);

    document.getElementById('arch-stat-count').textContent = filtered.length;
    document.getElementById('arch-stat-weight').textContent = `${totals.totalWeight.toFixed(2)} kg`;
    document.getElementById('arch-stat-cbm').textContent = `${totals.totalCbm.toFixed(4)} CBM`;

    archiveList.innerHTML = filtered.length ? '' : '<div class="empty-msg">لا توجد شحنات مُسلّمة في هذه الفترة</div>';
    filtered.forEach(item => {
        const deliveredBy = getDeliveredByActor(item);
        const card = document.createElement('div');
        card.className = 'shipment-card';
        card.innerHTML = `
            <div class="shipment-top-row">
                <div class="shipment-code">${item.pkg_code || item.tracking_number}</div>
                ${deliveredBy ? `<span class="badge-actor">👤 سُلّمت بواسطة: ${deliveredBy}</span>` : ''}
                <span class="badge">كان في طابق: ${item.shelf_id || '-'}</span>
                <span class="badge-success">مدة البقاء: ${calcDaysInWarehouse(item.created_at, item.delivered_at)}</span>
            </div>
            <div class="shipment-client">${item.client_name || 'بدون اسم'} ${item.client_code ? `(${item.client_code})` : ''}</div>
            <div class="shipment-specs">
                <span class="spec-chip">${Number(item.weight_kg || 0)} kg</span>
                <span class="spec-chip">${Number(item.cbm || 0)} CBM</span>
                <span class="spec-chip">طرد ${item.pkg_sequence || '1/1'}</span>
                <span class="spec-chip">${item.packaging_type || 'كيس'}</span>
                ${item.shipping_type ? `<span class="spec-chip">${item.shipping_type}</span>` : ''}
            </div>
            ${item.goods_type ? `<div class="shipment-meta">نوع البضاعة: ${item.goods_type}</div>` : ''}
            ${item.notes ? `<div class="shipment-meta">ملاحظة: ${item.notes}</div>` : ''}
            <div class="shipment-meta">تاريخ الإدخال: ${formatDate(item.created_at)} | تاريخ التسليم: ${formatDate(item.delivered_at)}</div>
            <div class="shipment-actions">
                <button class="btn btn-primary" data-restore="${item.id}">استرجاع إلى الرف ${item.shelf_id}</button>
            </div>
        `;
        archiveList.appendChild(card);
    });
}

document.getElementById('open-archive-btn').addEventListener('click', () => {
    renderArchiveList();
    archiveModal.classList.remove('hidden');
});
archiveSearchInput.addEventListener('input', renderArchiveList);
archiveDateFilter.addEventListener('change', () => {
    archiveCustomDates.classList.toggle('hidden', archiveDateFilter.value !== 'custom');
    renderArchiveList();
});
archiveDateFrom.addEventListener('change', renderArchiveList);
archiveDateTo.addEventListener('change', renderArchiveList);
document.getElementById('close-archive-modal').addEventListener('click', () => archiveModal.classList.add('hidden'));

archiveList.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-restore]');
    if (!btn) return;
    const item = archive.find(a => a.id === btn.dataset.restore);
    if (!item) return;

    const ok = await openCustomDialog({
        title: 'استرجاع الطرد للمخزن',
        message: `هل تريد استرجاع الطرد (${item.pkg_code}) من الأرشيف إلى الطابق ${item.shelf_id}؟`,
        type: 'info',
        confirmText: 'نعم، استرجاع',
        cancelText: 'إلغاء'
    });
    if (!ok) return;

    const { error } = await supabaseClient
        .from('shipments')
        .update({ status: 'in_warehouse', delivered_at: null })
        .eq('id', item.id);

    if (error) { showToast('خطأ في الاسترجاع', 'error'); return; }

    await logAudit('استرجاع', {
        tracking_number: item.tracking_number, pkg_code: item.pkg_code,
        client_code: item.client_code, client_name: item.client_name,
        to_shelf: item.shelf_id, details: `تم استرجاع الطرد من الأرشيف إلى ${item.shelf_id}`
    });
    showToast(`تم استرجاع ${item.pkg_code} إلى ${item.shelf_id}`, 'success');
    await fetchAllData();
});

// --- نافذة مساحة قاعدة البيانات والتخزين ---
const storageModal = document.getElementById('storage-modal');

function updateStorageStats() {
    const encoder = new TextEncoder();
    const overheadFactor = 2.6;

    const activeBytes = encoder.encode(JSON.stringify(shipments)).length * overheadFactor;
    const archiveBytes = encoder.encode(JSON.stringify(archive)).length * overheadFactor;
    const auditBytes = encoder.encode(JSON.stringify(auditLogs)).length * overheadFactor;
    const totalDbBytes = activeBytes + archiveBytes + auditBytes;

    const limitBytes = 500 * 1024 * 1024;
    const pct = Math.min(100, (totalDbBytes / limitBytes) * 100);

    document.getElementById('db-usage-percent').textContent = `${pct.toFixed(2)}%`;
    document.getElementById('db-progress-bar').style.width = `${Math.max(pct, 1)}%`;
    document.getElementById('db-used-size').textContent = formatBytes(totalDbBytes);
    document.getElementById('db-free-size').textContent = formatBytes(Math.max(0, limitBytes - totalDbBytes));

    document.getElementById('st-active-count').textContent = shipments.length;
    document.getElementById('st-active-size').textContent = formatBytes(activeBytes);
    document.getElementById('st-archive-count').textContent = archive.length;
    document.getElementById('st-archive-size').textContent = formatBytes(archiveBytes);
    document.getElementById('st-audit-count').textContent = auditLogs.length;
    document.getElementById('st-audit-size').textContent = formatBytes(auditBytes);

    const idbBytes = failedQueue.reduce((sum, f) => sum + (f.file ? f.file.size : 0), 0);
    let lsBytes = 0;
    for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        lsBytes += encoder.encode((k || '') + (localStorage.getItem(k) || '')).length;
    }

    document.getElementById('local-failed-count').textContent = `${failedQueue.length} صورة`;
    document.getElementById('local-idb-size').textContent = formatBytes(idbBytes);
    document.getElementById('local-ls-size').textContent = formatBytes(lsBytes);
}

document.getElementById('open-storage-btn').addEventListener('click', () => {
    updateStorageStats();
    storageModal.classList.remove('hidden');
});
document.getElementById('refresh-storage-btn').addEventListener('click', async () => {
    await fetchAllData();
    updateStorageStats();
    showToast('تم تحديث إحصائيات المساحة', 'success');
});
document.getElementById('close-storage-modal').addEventListener('click', () => storageModal.classList.add('hidden'));

// --- أزرار تصدير Excel الاحترافية (جرد المخزن + سجل الحركات + أرشيف المُسلّمة) ---
document.getElementById('export-excel-btn').addEventListener('click', async () => {
    const totals = calculateUniqueTotals(shipments);
    await exportProfessionalExcel({
        filename: `جرد_المخزن_${new Date().toISOString().slice(0, 10)}.xlsx`,
        sheetName: 'جرد المخزن',
        title: 'تقرير جرد المخزن الحالي — الوسام إكسبريس',
        subtitle: `تاريخ التصدير: ${formatDate(new Date().toISOString())} | إجمالي الطرود: ${shipments.length} | الوزن الفعلي: ${totals.totalWeight.toFixed(2)} kg | الحجم: ${totals.totalCbm.toFixed(4)} CBM`,
        columns: [
            { header: 'الطابق', key: 'shelf', width: 10 },
            { header: 'رقم التتبع', key: 'tracking', width: 26 },
            { header: 'رمز الطرد', key: 'pkg', width: 28 },
            { header: 'كود العميل', key: 'ccode', width: 14 },
            { header: 'اسم العميل', key: 'cname', width: 22 },
            { header: 'الوزن (kg)', key: 'weight', width: 13 },
            { header: 'الحجم (CBM)', key: 'cbm', width: 14 },
            { header: 'التسلسل', key: 'seq', width: 11 },
            { header: 'نوع الشحن', key: 'ship', width: 15 },
            { header: 'نوع البضاعة', key: 'goods', width: 20 },
            { header: 'التغليف', key: 'pack', width: 12 },
            { header: 'مدة البقاء', key: 'age', width: 13 },
            { header: 'تاريخ الإدخال', key: 'date', width: 20 },
            { header: 'ملاحظات', key: 'notes', width: 28 }
        ],
        rows: shipments.map(s => ({
            shelf: s.shelf_id, tracking: s.tracking_number, pkg: s.pkg_code,
            ccode: s.client_code, cname: s.client_name, weight: Number(s.weight_kg || 0),
            cbm: Number(s.cbm || 0), seq: s.pkg_sequence || '1/1', ship: s.shipping_type || '-',
            goods: s.goods_type || '-', pack: s.packaging_type || 'كيس',
            age: calcDaysInWarehouse(s.created_at), date: formatDate(s.created_at), notes: s.notes || ''
        })),
        summaryRow: {
            shelf: 'الإجمالي', tracking: `${shipments.length} طرد`, pkg: `${totals.uniqueCount} شحنة فريدة`,
            weight: Number(totals.totalWeight.toFixed(2)), cbm: Number(totals.totalCbm.toFixed(4))
        }
    });
    showToast('تم تصدير جرد المخزن الاحترافي بنجاح', 'success');
});

document.getElementById('export-audit-btn').addEventListener('click', async () => {
    const filtered = getFilteredAuditLogs();
    await exportProfessionalExcel({
        filename: `سجل_الحركات_${new Date().toISOString().slice(0, 10)}.xlsx`,
        sheetName: 'سجل الحركات',
        title: 'سجل الحركات الشامل (Audit Log) — الوسام إكسبريس',
        subtitle: `تاريخ التصدير: ${formatDate(new Date().toISOString())} | عدد الحركات: ${filtered.length}`,
        columns: [
            { header: 'نوع الحركة', key: 'act', width: 13 },
            { header: 'بواسطة الموظف', key: 'actor', width: 18 },
            { header: 'رقم التتبع', key: 'tracking', width: 26 },
            { header: 'رمز الطرد', key: 'pkg', width: 28 },
            { header: 'كود العميل', key: 'ccode', width: 14 },
            { header: 'اسم العميل', key: 'cname', width: 22 },
            { header: 'من طابق', key: 'from', width: 12 },
            { header: 'إلى طابق', key: 'to', width: 12 },
            { header: 'التفاصيل الكاملة', key: 'details', width: 36 },
            { header: 'التاريخ والوقت', key: 'date', width: 20 }
        ],
        rows: filtered.map(l => {
            const { actor, cleanDetails } = extractActorInfo(l.details);
            return {
                act: l.action_type, actor, tracking: l.tracking_number || '-', pkg: l.pkg_code || '-',
                ccode: l.client_code || '-', cname: l.client_name || '-', from: l.from_shelf || '-',
                to: l.to_shelf || '-', details: cleanDetails || '-', date: formatDate(l.created_at)
            };
        })
    });
    showToast('تم تصدير سجل الحركات الاحترافي بنجاح', 'success');
});

document.getElementById('export-archive-btn').addEventListener('click', async () => {
    const filtered = getFilteredArchive();
    const totals = calculateUniqueTotals(filtered);
    await exportProfessionalExcel({
        filename: `أرشيف_المسلمة_${new Date().toISOString().slice(0, 10)}.xlsx`,
        sheetName: 'أرشيف المُسلّمة',
        title: 'تقرير الشحنات المُسلّمة (الأرشيف) — الوسام إكسبريس',
        subtitle: `تاريخ التصدير: ${formatDate(new Date().toISOString())} | الطرود: ${filtered.length} | الوزن: ${totals.totalWeight.toFixed(2)} kg | الحجم: ${totals.totalCbm.toFixed(4)} CBM`,
        columns: [
            { header: 'الطابق السابق', key: 'shelf', width: 13 },
            { header: 'سُلّمت بواسطة', key: 'actor', width: 18 },
            { header: 'رقم التتبع', key: 'tracking', width: 26 },
            { header: 'رمز الطرد', key: 'pkg', width: 28 },
            { header: 'كود العميل', key: 'ccode', width: 14 },
            { header: 'اسم العميل', key: 'cname', width: 22 },
            { header: 'الوزن (kg)', key: 'weight', width: 13 },
            { header: 'الحجم (CBM)', key: 'cbm', width: 14 },
            { header: 'التسلسل', key: 'seq', width: 11 },
            { header: 'التغليف', key: 'pack', width: 12 },
            { header: 'نوع الشحن', key: 'ship', width: 15 },
            { header: 'تاريخ الإدخال', key: 'inDate', width: 20 },
            { header: 'تاريخ التسليم', key: 'outDate', width: 20 },
            { header: 'مدة البقاء', key: 'stay', width: 13 },
            { header: 'ملاحظات', key: 'notes', width: 26 }
        ],
        rows: filtered.map(a => ({
            shelf: a.shelf_id || '-', actor: getDeliveredByActor(a) || '-', tracking: a.tracking_number, pkg: a.pkg_code,
            ccode: a.client_code || '-', cname: a.client_name || '-', weight: Number(a.weight_kg || 0),
            cbm: Number(a.cbm || 0), seq: a.pkg_sequence || '1/1', pack: a.packaging_type || 'كيس',
            ship: a.shipping_type || '-', inDate: formatDate(a.created_at),
            outDate: formatDate(a.delivered_at), stay: calcDaysInWarehouse(a.created_at, a.delivered_at),
            notes: a.notes || ''
        })),
        summaryRow: {
            shelf: 'الإجمالي', actor: `${filtered.length} طرد مُسلّم`, tracking: `${totals.uniqueCount} شحنة فريدة`,
            weight: Number(totals.totalWeight.toFixed(2)), cbm: Number(totals.totalCbm.toFixed(4))
        }
    });
    showToast('تم تصدير أرشيف المُسلّمة الاحترافي بنجاح', 'success');
});


document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const view = CAMERA_VIEWS[btn.dataset.view];
        if (view) flyCameraTo(view.pos, view.target);
    });
});

document.getElementById('close-drawer-btn').addEventListener('click', () => shelfDrawer.classList.add('hidden'));

const settingsModal = document.getElementById('settings-modal');
document.getElementById('open-settings-btn').addEventListener('click', () => {
    document.getElementById('api-key-input').value = geminiApiKey;
    document.getElementById('aging-days-input').value = agingDays;
    settingsModal.classList.remove('hidden');
});
document.getElementById('close-settings-modal').addEventListener('click', () => settingsModal.classList.add('hidden'));
document.getElementById('save-settings-btn').addEventListener('click', () => {
    geminiApiKey = document.getElementById('api-key-input').value.trim();
    agingDays = parseInt(document.getElementById('aging-days-input').value, 10) || 15;
    localStorage.setItem('warehouse_gemini_key', geminiApiKey);
    localStorage.setItem('warehouse_aging_days', String(agingDays));
    cachedFastModel = null;
    cachedDeepModel = null;
    cachedAvailableModels = null;
    settingsModal.classList.add('hidden');
    showToast('تم حفظ الإعدادات بنجاح', 'success');
    syncCargo3D();
});

window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !editModal.classList.contains('hidden')) {
        closeEditShipmentModal();
        return;
    }
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
    if (!dialogModal.classList.contains('hidden') || !editModal.classList.contains('hidden')) return;

    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        cameraAnim = null;

        const offset = camera.position.clone().sub(controls.target);
        const zoomFactor = e.key === 'ArrowUp' ? 0.88 : 1.14;
        const newDist = THREE.MathUtils.clamp(
            offset.length() * zoomFactor,
            controls.minDistance,
            controls.maxDistance
        );

        offset.setLength(newDist);
        camera.position.copy(controls.target).add(offset);
    }
});

// ==========================================
// نظام الموظفين + الصلاحيات اللحظية + المراقبة المباشرة (Live Presence)
// ==========================================
let currentUser = null;
let allUsersList = [];
let presenceChannel = null;
let currentActivityText = 'يتصفح نظرة عامة';

const PERM_LABELS = [
    { key: 'add', label: 'إضافة شحنات يدوياً' },
    { key: 'ai_scan', label: 'الرفع والمسح بالـ AI' },
    { key: 'edit', label: 'تعديل الشحنات' },
    { key: 'move', label: 'نقل بين الطوابق' },
    { key: 'deliver', label: 'تسليم الشحنات' },
    { key: 'delete', label: 'حذف الشحنات' },
    { key: 'restore', label: 'استرجاع من الأرشيف' },
    { key: 'view_audit', label: 'عرض سجل الحركات' },
    { key: 'view_archive', label: 'عرض أرشيف المُسلّمة' },
    { key: 'export_excel', label: 'تصدير ملفات Excel' },
    { key: 'view_storage', label: 'عرض مساحة البيانات' },
    { key: 'settings', label: 'إعدادات النظام و AI' }
];

function hasPerm(key) {
    if (!currentUser) return false;
    if (currentUser.is_admin) return true;
    return Boolean(currentUser.permissions && currentUser.permissions[key]);
}

function applyPermissionsUI() {
    if (!currentUser) return;

    document.getElementById('current-user-name').textContent =
        `${currentUser.display_name}${currentUser.is_admin ? ' ★' : ''}`;

    // إظهار لوحة إدارة الموظفين للأدمن فقط
    document.getElementById('open-users-btn').classList.toggle('hidden', !currentUser.is_admin);

    // إخفاء أو إظهار أزرار السلايد بار والدرج حسب الصلاحيات
    document.getElementById('open-failed-btn').classList.toggle('hidden', !hasPerm('ai_scan'));
    document.getElementById('open-audit-btn').classList.toggle('hidden', !hasPerm('view_audit'));
    document.getElementById('open-archive-btn').classList.toggle('hidden', !hasPerm('view_archive'));
    document.getElementById('open-storage-btn').classList.toggle('hidden', !hasPerm('view_storage'));
    document.getElementById('export-excel-btn').classList.toggle('hidden', !hasPerm('export_excel'));
    document.getElementById('export-audit-btn').classList.toggle('hidden', !hasPerm('export_excel'));
    document.getElementById('export-archive-btn').classList.toggle('hidden', !hasPerm('export_excel'));
    document.getElementById('open-settings-btn').classList.toggle('hidden', !hasPerm('settings'));
    document.getElementById('drawer-ai-box').classList.toggle('hidden', !hasPerm('ai_scan'));
    document.getElementById('drawer-manual-box').classList.toggle('hidden', !hasPerm('add'));

    // تحديث أزرار البطاقات داخل الدرج إن كان مفتوحاً
    const toggleActionBtns = () => {
        document.querySelectorAll('button[data-action="edit"]').forEach(b => b.classList.toggle('hidden', !hasPerm('edit')));
        document.querySelectorAll('button[data-action="move"]').forEach(b => b.classList.toggle('hidden', !hasPerm('move')));
        document.querySelectorAll('button[data-action="deliver"]').forEach(b => b.classList.toggle('hidden', !hasPerm('deliver')));
        document.querySelectorAll('button[data-action="delete"]').forEach(b => b.classList.toggle('hidden', !hasPerm('delete')));
        document.querySelectorAll('button[data-restore]').forEach(b => b.classList.toggle('hidden', !hasPerm('restore')));
    };
    toggleActionBtns();

    // مراقب تلقائي لإخفاء أزرار البطاقات فور إعادة رسم الدرج أو الأرشيف
    if (!window._permObserverAttached) {
        window._permObserverAttached = true;
        const obs = new MutationObserver(toggleActionBtns);
        obs.observe(document.getElementById('shelf-shipments-list'), { childList: true, subtree: true });
        obs.observe(document.getElementById('archive-list'), { childList: true, subtree: true });
    }
}

// --- نظام المراقبة الحية (Live Presence) لمعرفة من فاتح البرنامج وماذا يفعل ---
function setupPresenceChannel() {
    if (!currentUser) return;
    if (presenceChannel) supabaseClient.removeChannel(presenceChannel);

    presenceChannel = supabaseClient.channel('warehouse-online-presence', {
        config: { presence: { key: currentUser.username } }
    });

    presenceChannel
        .on('presence', { event: 'sync' }, () => {
            const state = presenceChannel.presenceState();
            const users = [];
            Object.values(state).forEach(arr => {
                if (arr && arr.length) users.push(arr[0]);
            });

            document.getElementById('online-count-text').textContent = `${users.length} متصل`;
            const listEl = document.getElementById('presence-list');
            listEl.innerHTML = users.length ? '' : '<div class="empty-msg">لا يوجد متصلون</div>';

            users.forEach(u => {
                const row = document.createElement('div');
                row.className = 'presence-user-row';
                row.innerHTML = `
                    <div class="presence-user-top">
                        <span class="live-dot"></span>
                        <span>${u.display_name} ${u.username === currentUser.username ? '(أنت)' : ''}</span>
                    </div>
                    <div class="presence-activity">${u.activity || 'متصل الآن'}</div>
                `;
                listEl.appendChild(row);
            });
        })
        .subscribe(async (status) => {
            if (status === 'SUBSCRIBED') {
                await presenceChannel.track({
                    username: currentUser.username,
                    display_name: currentUser.display_name,
                    activity: currentActivityText,
                    online_at: new Date().toISOString()
                });
            }
        });
}

function updateMyActivity(activityText) {
    currentActivityText = activityText;
    if (presenceChannel && currentUser) {
        presenceChannel.track({
            username: currentUser.username,
            display_name: currentUser.display_name,
            activity: currentActivityText,
            online_at: new Date().toISOString()
        });
    }
}

document.getElementById('open-presence-btn').addEventListener('click', () => {
    document.getElementById('presence-popover').classList.toggle('hidden');
});
document.getElementById('close-presence-btn').addEventListener('click', () => {
    document.getElementById('presence-popover').classList.add('hidden');
});

// ربط تتبع النشاط بالبحث والتنقل وفتح الرفوف
document.getElementById('search-input').addEventListener('input', (e) => {
    const q = e.target.value.trim();
    updateMyActivity(q ? `يبحث عن: "${q}"` : 'يتصفح المخزن');
});
document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => updateMyActivity(`ينظر إلى: ${btn.textContent.trim()}`));
});
const _origOpenDrawer = openShelfDrawer;
openShelfDrawer = function(shelfId) {
    _origOpenDrawer(shelfId);
    updateMyActivity(`يتصفح الطابق ${shelfId}`);
};

// --- لوحة إدارة الموظفين والصلاحيات (للأدمن فقط) ---
const usersModal = document.getElementById('users-modal');
const usersAdminList = document.getElementById('users-admin-list');

async function fetchUsersForAdmin() {
    const { data, error } = await supabaseClient
        .from('warehouse_users')
        .select('*')
        .order('created_at', { ascending: false });

    if (error) return;
    allUsersList = data || [];

    const pendingCount = allUsersList.filter(u => !u.is_approved).length;
    const badge = document.getElementById('pending-users-badge');
    badge.textContent = pendingCount;
    badge.classList.toggle('hidden', pendingCount === 0);

    if (!usersModal.classList.contains('hidden')) renderUsersAdminList();
}

function renderUsersAdminList() {
    usersAdminList.innerHTML = allUsersList.length ? '' : '<div class="empty-msg">لا يوجد موظفون</div>';
    allUsersList.forEach(u => {
        const card = document.createElement('div');
        card.className = `user-admin-card ${!u.is_approved ? 'pending' : ''}`;
        const perms = u.permissions || {};

        card.innerHTML = `
            <div class="user-admin-header">
                <div>
                    <strong>${u.display_name}</strong>
                    <span class="subtitle">(@${u.username})</span>
                    ${u.is_admin ? '<span class="badge-deep">مدير النظام</span>' : ''}
                    ${!u.is_approved ? '<span class="badge-warning">بانتظار موافقتك</span>' : '<span class="badge-success">مفعّل</span>'}
                </div>
                <div class="header-actions">
                    ${!u.is_admin ? `
                        <button class="btn ${u.is_approved ? 'btn-warning' : 'btn-success'}" data-uact="toggle-approve" data-uid="${u.id}">
                            ${u.is_approved ? 'إيقاف الحساب' : 'موافقة وتفعيل'}
                        </button>
                        <button class="btn btn-danger" data-uact="delete-user" data-uid="${u.id}">حذف</button>
                    ` : ''}
                </div>
            </div>
            ${!u.is_admin ? `
                <div class="perm-grid">
                    ${PERM_LABELS.map(p => `
                        <label class="perm-toggle">
                            <input type="checkbox" data-uid="${u.id}" data-pkey="${p.key}" ${perms[p.key] ? 'checked' : ''}>
                            <span>${p.label}</span>
                        </label>
                    `).join('')}
                </div>
            ` : '<div class="shipment-meta">يمتلك جميع الصلاحيات الكاملة بشكل دائم.</div>'}
        `;
        usersAdminList.appendChild(card);
    });
}

usersAdminList.addEventListener('change', async (e) => {
    const cb = e.target.closest('input[type="checkbox"][data-pkey]');
    if (!cb) return;
    const { uid, pkey } = cb.dataset;
    const user = allUsersList.find(u => u.id === uid);
    if (!user) return;

    const updatedPerms = { ...(user.permissions || {}), [pkey]: cb.checked };
    const { error } = await supabaseClient
        .from('warehouse_users')
        .update({ permissions: updatedPerms })
        .eq('id', uid);

    if (error) {
        showToast('خطأ في تحديث الصلاحية', 'error');
        cb.checked = !cb.checked;
    } else {
        user.permissions = updatedPerms;
        showToast(`تم تحديث صلاحيات ${user.display_name} فوراً`, 'success');
    }
});

usersAdminList.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-uact]');
    if (!btn) return;
    const { uact, uid } = btn.dataset;
    const user = allUsersList.find(u => u.id === uid);
    if (!user) return;

    if (uact === 'toggle-approve') {
        const nextVal = !user.is_approved;
        await supabaseClient.from('warehouse_users').update({ is_approved: nextVal }).eq('id', uid);
        showToast(nextVal ? `تم تفعيل حساب ${user.display_name}` : `تم إيقاف حساب ${user.display_name}`, 'success');
        await fetchUsersForAdmin();
    } else if (uact === 'delete-user') {
        const ok = await openCustomDialog({
            title: 'حذف حساب موظف',
            message: `هل تريد حذف حساب (${user.display_name}) نهائياً؟`,
            type: 'danger',
            confirmText: 'حذف',
            cancelText: 'إلغاء'
        });
        if (!ok) return;
        await supabaseClient.from('warehouse_users').delete().eq('id', uid);
        showToast(`تم حذف ${user.display_name}`, 'warning');
        await fetchUsersForAdmin();
    }
});

document.getElementById('open-users-btn').addEventListener('click', async () => {
    await fetchUsersForAdmin();
    renderUsersAdminList();
    usersModal.classList.remove('hidden');
});
document.getElementById('close-users-modal').addEventListener('click', () => usersModal.classList.add('hidden'));

// مزامنة الصلاحيات لحظياً: إذا غيّر الأدمن صلاحية موظف، تتحدث عنده فوراً بدون رفرش!
function setupUsersRealtime() {
    supabaseClient
        .channel('warehouse-users-sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'warehouse_users' }, async () => {
            if (currentUser && currentUser.is_admin) await fetchUsersForAdmin();
            if (currentUser) {
                const { data } = await supabaseClient
                    .from('warehouse_users')
                    .select('*')
                    .eq('id', currentUser.id)
                    .single();

                if (!data || !data.is_approved) {
                    showToast('تم إيقاف حسابك من قبل المدير', 'error');
                    logoutUser();
                } else {
                    currentUser = data;
                    applyPermissionsUI();
                }
            }
        })
        .subscribe();
}

// --- نظام تسجيل الدخول لأول مرة فقط ---
const authOverlay = document.getElementById('auth-overlay');
const authForm = document.getElementById('auth-form');
const authError = document.getElementById('auth-error');
let authMode = 'login';

document.getElementById('tab-login-btn').addEventListener('click', () => {
    authMode = 'login';
    document.getElementById('tab-login-btn').classList.add('active');
    document.getElementById('tab-register-btn').classList.remove('active');
    document.getElementById('auth-display-wrap').classList.add('hidden');
    document.getElementById('auth-submit-btn').textContent = 'دخول للنظام';
    authError.classList.add('hidden');
});

document.getElementById('tab-register-btn').addEventListener('click', () => {
    authMode = 'register';
    document.getElementById('tab-register-btn').classList.add('active');
    document.getElementById('tab-login-btn').classList.remove('active');
    document.getElementById('auth-display-wrap').classList.remove('hidden');
    document.getElementById('auth-submit-btn').textContent = 'إرسال طلب انضمام للمدير';
    authError.classList.add('hidden');
});

function showAuthErr(msg) {
    authError.textContent = msg;
    authError.classList.remove('hidden');
}

function logoutUser() {
    localStorage.removeItem('warehouse_saved_user');
    currentUser = null;
    if (presenceChannel) supabaseClient.removeChannel(presenceChannel);
    authOverlay.classList.remove('hidden');
}

document.getElementById('logout-btn').addEventListener('click', async () => {
    const ok = await openCustomDialog({
        title: 'تسجيل الخروج',
        message: 'هل تريد تسجيل الخروج من حسابك؟',
        type: 'warning',
        confirmText: 'خروج',
        cancelText: 'إلغاء'
    });
    if (ok) logoutUser();
});

async function completeLogin(user) {
    currentUser = user;
    localStorage.setItem('warehouse_saved_user', JSON.stringify({ username: user.username, pin_code: user.pin_code }));
    authOverlay.classList.add('hidden');
    applyPermissionsUI();
    setupPresenceChannel();
    setupUsersRealtime();
    if (user.is_admin) await fetchUsersForAdmin();
    showToast(`أهلاً بك ${user.display_name}`, 'success');
}

authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    authError.classList.add('hidden');

    const username = document.getElementById('auth-username').value.trim().toLowerCase();
    const pin = document.getElementById('auth-pin').value.trim();
    const displayName = document.getElementById('auth-display-name').value.trim();

    if (authMode === 'login') {
        const { data, error } = await supabaseClient
            .from('warehouse_users')
            .select('*')
            .eq('username', username)
            .eq('pin_code', pin)
            .maybeSingle();

        if (error || !data) {
            showAuthErr('اسم المستخدم أو الرمز السري غير صحيح');
            return;
        }
        if (!data.is_approved) {
            showAuthErr('حسابك بانتظار موافقة المدير لتفعيله ومنحك الصلاحيات');
            return;
        }
        await completeLogin(data);
    } else {
        if (!displayName) {
            showAuthErr('يرجى كتابة الاسم الظاهر في سجل الحركات');
            return;
        }
        const { error } = await supabaseClient.from('warehouse_users').insert([{
            username,
            display_name: displayName,
            pin_code: pin,
            is_admin: false,
            is_approved: false
        }]);
        if (error) {
            showAuthErr(error.code === '23505' ? 'اسم المستخدم مستخدم مسبقاً' : error.message);
            return;
        }
        showToast('تم إرسال طلبك بنجاح! أبلغ المدير لتفعيل حسابك ومنحك الصلاحيات.', 'success');
        document.getElementById('tab-login-btn').click();
    }
});

async function initAuthSystem() {
    const saved = localStorage.getItem('warehouse_saved_user');
    if (saved) {
        try {
            const { username, pin_code } = JSON.parse(saved);
            const { data } = await supabaseClient
                .from('warehouse_users')
                .select('*')
                .eq('username', username)
                .eq('pin_code', pin_code)
                .maybeSingle();

            if (data && data.is_approved) {
                await completeLogin(data);
                return;
            }
        } catch (_) {}
    }
    authOverlay.classList.remove('hidden');
}

// ==========================================
// 11. نظام شخصيات Roblox 3D + المشي عبر الأبواب + استوديو الملابس
// ==========================================
const DEFAULT_AVATAR = {
    gender: 'male',
    skin: '#f5cba7',
    hairStyle: 'short',
    hairColor: '#1e293b',
    shirtColor: '#2563eb',
    pantsColor: '#1e293b',
    accessory: 'none'
};

const AVATAR_PRESETS = {
    manager: { gender: 'male', skin: '#f5cba7', hairStyle: 'short', hairColor: '#1e293b', shirtColor: '#0f172a', pantsColor: '#0f172a', accessory: 'crown' },
    worker: { gender: 'male', skin: '#e0ac69', hairStyle: 'helmet', hairColor: '#facc15', shirtColor: '#ea580c', pantsColor: '#1e3a8a', accessory: 'vest' },
    casual_boy: { gender: 'male', skin: '#f5cba7', hairStyle: 'spiky', hairColor: '#3f2a1d', shirtColor: '#16a34a', pantsColor: '#334155', accessory: 'glasses' },
    girl_hijab: { gender: 'female', skin: '#fde2c4', hairStyle: 'hijab', hairColor: '#7c3aed', shirtColor: '#ec4899', pantsColor: '#334155', accessory: 'none' },
    girl_style: { gender: 'female', skin: '#fde2c4', hairStyle: 'ponytail', hairColor: '#4a2c16', shirtColor: '#06b6d4', pantsColor: '#1e293b', accessory: 'headset' }
};

// إضافة صلاحية إظهار/تخصيص الشخصية 3D إلى قائمة الصلاحيات
if (!PERM_LABELS.some(p => p.key === 'show_avatar')) {
   PERM_LABELS.push({ key: 'show_avatar', label: 'إظهار وتخصيص الشخصية' });

}

const activeAvatars = new Map(); // username -> { group, limbs, path, currentZone, configKey, pos }
let myCurrentZone = 'room1';

// نقاط التنقل عبر الأبواب والممرات لكي تمشي الشخصية بشكل واقعي بدون اختراق الجدران
const ZONE_NODES = {
    overview:   { x: 0.8,  z: 1.5 },
    room1:      { x: 0.8,  z: 0.5 },
    r1_exit:    { x: -1.5, z: -2.9 },
    hall_top:   { x: -5.3, z: -2.9 },
    solar_door: { x: -5.3, z: -1.2 },
    solarRoom:  { x: -4.8, z: 1.2 },
    hallway:    { x: -5.8, z: -6.5 },
    r2_door:    { x: -5.8, z: -10.0 },
    room2:      { x: -2.0, z: -11.5 },
    cc_door:    { x: -5.8, z: -15.2 },
    callcenter: { x: -4.2, z: -17.6 }
};

const ZONE_GRAPH = {
    overview:   ['room1'],
    room1:      ['overview', 'r1_exit'],
    r1_exit:    ['room1', 'hall_top'],
    hall_top:   ['r1_exit', 'solar_door', 'hallway'],
    solar_door: ['hall_top', 'solarRoom'],
    solarRoom:  ['solar_door'],
    hallway:    ['hall_top', 'r2_door'],
    r2_door:    ['hallway', 'room2', 'cc_door'],
    room2:      ['r2_door'],
    cc_door:    ['r2_door', 'callcenter'],
    callcenter: ['cc_door']
};

function computeZonePath(fromZone, toZone) {
    if (!ZONE_NODES[fromZone]) fromZone = 'room1';
    if (!ZONE_NODES[toZone]) toZone = 'room1';
    if (fromZone === toZone) return [new THREE.Vector3(ZONE_NODES[toZone].x, 0, ZONE_NODES[toZone].z)];

    const queue = [[fromZone]];
    const visited = new Set([fromZone]);
    while (queue.length) {
        const path = queue.shift();
        const last = path[path.length - 1];
        if (last === toZone) {
            return path.slice(1).map(n => new THREE.Vector3(ZONE_NODES[n].x, 0, ZONE_NODES[n].z));
        }
        for (const next of (ZONE_GRAPH[last] || [])) {
            if (!visited.has(next)) {
                visited.add(next);
                queue.push([...path, next]);
            }
        }
    }
    return [new THREE.Vector3(ZONE_NODES[toZone].x, 0, ZONE_NODES[toZone].z)];
}

function createNameTagSprite(name) {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 80;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.beginPath();
    ctx.roundRect(10, 12, 300, 56, 26);
    ctx.fill();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 30px Segoe UI, Tahoma, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name, 160, 41);

    const tex = new THREE.CanvasTexture(canvas);
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(1.35, 0.34, 1);
    sprite.position.set(0, 2.25, 0);
    return sprite;
}

function createRobloxFaceTexture(gender) {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, 128, 128);

    // عيون روبلوكس الكلاسيكية
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(44, 52, 7, 0, Math.PI * 2);
    ctx.arc(84, 52, 7, 0, Math.PI * 2);
    ctx.fill();

    // رموش بسيطة لشخصية البنت
    if (gender === 'female') {
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(36, 44); ctx.lineTo(31, 40);
        ctx.moveTo(92, 44); ctx.lineTo(97, 40);
        ctx.stroke();
    }

    // ابتسامة
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(64, 68, 18, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();

    return new THREE.CanvasTexture(canvas);
}

function createRobloxAvatarMesh(displayName, rawCfg) {
    const cfg = { ...DEFAULT_AVATAR, ...(rawCfg || {}) };
    const root = new THREE.Group();

    const skinMat = new THREE.MeshStandardMaterial({ color: cfg.skin, roughness: 0.5 });
    const shirtMat = new THREE.MeshStandardMaterial({ color: cfg.shirtColor, roughness: 0.6 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: cfg.pantsColor, roughness: 0.7 });
    const hairMat = new THREE.MeshStandardMaterial({ color: cfg.hairColor, roughness: 0.5 });
    const shoeMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.8 });

    // الأرجل (بمفاصل للمشي)
    const leftLegPivot = new THREE.Group();
    leftLegPivot.position.set(-0.13, 0.65, 0);
    const lLeg = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.62, 0.22), pantsMat);
    lLeg.position.y = -0.31;
    lLeg.castShadow = true;
    leftLegPivot.add(lLeg);
    const lShoe = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.1, 0.26), shoeMat);
    lShoe.position.set(0, -0.6, 0.02);
    leftLegPivot.add(lShoe);
    root.add(leftLegPivot);

    const rightLegPivot = new THREE.Group();
    rightLegPivot.position.set(0.13, 0.65, 0);
    const rLeg = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.62, 0.22), pantsMat);
    rLeg.position.y = -0.31;
    rLeg.castShadow = true;
    rightLegPivot.add(rLeg);
    const rShoe = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.1, 0.26), shoeMat);
    rShoe.position.set(0, -0.6, 0.02);
    rightLegPivot.add(rShoe);
    root.add(rightLegPivot);

    // الجذع (Torso)
    const torsoW = cfg.gender === 'female' ? 0.44 : 0.5;
    const torso = new THREE.Mesh(new THREE.BoxGeometry(torsoW, 0.64, 0.26), shirtMat);
    torso.position.y = 0.98;
    torso.castShadow = true;
    root.add(torso);

    // الأذرع (بمفاصل للمشي)
    const armOffset = torsoW / 2 + 0.1;
    const leftArmPivot = new THREE.Group();
    leftArmPivot.position.set(-armOffset, 1.25, 0);
    const lArmTop = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.36, 0.18), shirtMat);
    lArmTop.position.y = -0.18;
    const lHand = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.22, 0.17), skinMat);
    lHand.position.y = -0.45;
    leftArmPivot.add(lArmTop, lHand);
    root.add(leftArmPivot);

    const rightArmPivot = new THREE.Group();
    rightArmPivot.position.set(armOffset, 1.25, 0);
    const rArmTop = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.36, 0.18), shirtMat);
    rArmTop.position.y = -0.18;
    const rHand = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.22, 0.17), skinMat);
    rHand.position.y = -0.45;
    rightArmPivot.add(rArmTop, rHand);
    root.add(rightArmPivot);

    // الرأس (أسلوب روبلوكس)
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.42), skinMat);
    head.position.y = 1.54;
    head.castShadow = true;
    root.add(head);

    const facePlane = new THREE.Mesh(
        new THREE.PlaneGeometry(0.36, 0.36),
        new THREE.MeshBasicMaterial({ map: createRobloxFaceTexture(cfg.gender), transparent: true })
    );
    facePlane.position.set(0, 1.54, 0.215);
    root.add(facePlane);

    // الشعر / الحجاب / القبعة / الخوذة
    if (cfg.hairStyle === 'short') {
        const hairTop = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.13, 0.45), hairMat);
        hairTop.position.set(0, 1.77, 0);
        const hairBack = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.36, 0.1), hairMat);
        hairBack.position.set(0, 1.56, -0.19);
        root.add(hairTop, hairBack);
    } else if (cfg.hairStyle === 'spiky') {
        const base = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.12, 0.45), hairMat);
        base.position.set(0, 1.77, 0);
        root.add(base);
        [-0.12, 0, 0.12].forEach(sx => {
            const spike = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.22, 4), hairMat);
            spike.position.set(sx, 1.88, 0.05);
            root.add(spike);
        });
    } else if (cfg.hairStyle === 'long' || cfg.hairStyle === 'ponytail') {
        const top = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.46), hairMat);
        top.position.set(0, 1.77, 0);
        const back = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.65, 0.14), hairMat);
        back.position.set(0, 1.42, -0.2);
        root.add(top, back);
        if (cfg.hairStyle === 'ponytail') {
            const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.05, 0.4, 8), hairMat);
            tail.position.set(0, 1.52, -0.32);
            tail.rotation.x = 0.35;
            root.add(tail);
        }
    } else if (cfg.hairStyle === 'hijab') {
        const wrapTop = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.14, 0.48), hairMat);
        wrapTop.position.set(0, 1.77, 0);
        const wrapSideL = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.45, 0.46), hairMat);
        wrapSideL.position.set(-0.22, 1.54, -0.02);
        const wrapSideR = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.45, 0.46), hairMat);
        wrapSideR.position.set(0.22, 1.54, -0.02);
        const wrapBack = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.52, 0.14), hairMat);
        wrapBack.position.set(0, 1.5, -0.2);
        const drape = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.18, 0.3), hairMat);
        drape.position.set(0, 1.3, 0.02);
        root.add(wrapTop, wrapSideL, wrapSideR, wrapBack, drape);
    } else if (cfg.hairStyle === 'cap') {
        const capTop = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.46), hairMat);
        capTop.position.set(0, 1.78, 0);
        const visor = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.04, 0.26), hairMat);
        visor.position.set(0, 1.72, 0.28);
        root.add(capTop, visor);
    } else if (cfg.hairStyle === 'helmet') {
        const helmMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.25 });
        const dome = new THREE.Mesh(new THREE.SphereGeometry(0.28, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2), helmMat);
        dome.position.set(0, 1.69, 0);
        const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.04, 16), helmMat);
        brim.position.set(0, 1.7, 0);
        root.add(dome, brim);
    }

    // الإكسسوارات
    if (cfg.accessory === 'glasses') {
        const gMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.1, metalness: 0.8 });
        const lens = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.1, 0.05), gMat);
        lens.position.set(0, 1.58, 0.22);
        root.add(lens);
    } else if (cfg.accessory === 'vest') {
        const vMat = new THREE.MeshStandardMaterial({ color: 0x84cc16, emissive: 0x4d7c0f, emissiveIntensity: 0.25 });
        const vest = new THREE.Mesh(new THREE.BoxGeometry(torsoW + 0.04, 0.56, 0.29), vMat);
        vest.position.y = 0.98;
        root.add(vest);
    } else if (cfg.accessory === 'headset') {
        const hMat = new THREE.MeshStandardMaterial({ color: 0x1e293b });
        const band = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.025, 8, 20, Math.PI), hMat);
        band.position.set(0, 1.62, 0);
        const mic = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.22), hMat);
        mic.position.set(-0.22, 1.48, 0.12);
        root.add(band, mic);
    } else if (cfg.accessory === 'crown') {
        const cMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, metalness: 0.8, roughness: 0.2 });
        const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.16, 0.14, 6), cMat);
        crown.position.set(0, 1.9, 0);
        root.add(crown);
    }

    // الاسم العائم فوق رأس الشخصية
    root.add(createNameTagSprite(displayName));

    return {
        group: root,
        limbs: { leftLegPivot, rightLegPivot, leftArmPivot, rightArmPivot }
    };
}

function syncAvatarsFromPresence(onlineUsers) {
    const seen = new Set();

    onlineUsers.forEach((u, idx) => {
        if (u.show_avatar === false) return; // احترام صلاحية إخفاء الشخصية
        seen.add(u.username);

        const cfgKey = JSON.stringify(u.avatar || DEFAULT_AVATAR) + u.display_name;
        const targetZone = u.zone || 'room1';
        let av = activeAvatars.get(u.username);

        if (!av || av.configKey !== cfgKey) {
            const oldPos = av ? av.group.position.clone() : new THREE.Vector3(
                (ZONE_NODES[targetZone]?.x || 0.8) + (idx % 3 - 1) * 0.55,
                0,
                (ZONE_NODES[targetZone]?.z || 0.5) + Math.floor(idx / 3) * 0.55
            );
            if (av) scene.remove(av.group);

            const built = createRobloxAvatarMesh(u.display_name, u.avatar);
            built.group.position.copy(oldPos);
            scene.add(built.group);

            av = {
                group: built.group,
                limbs: built.limbs,
                path: [],
                currentZone: av ? av.currentZone : targetZone,
                configKey: cfgKey
            };
            activeAvatars.set(u.username, av);
        }

        if (av.currentZone !== targetZone) {
            const newPath = computeZonePath(av.currentZone, targetZone);
            // إزاحة بسيطة عند نقطة الوصول لمنع تداخل شخصيتين في نفس المكان
            if (newPath.length) {
                const lastPt = newPath[newPath.length - 1];
                lastPt.x += ((idx % 3) - 1) * 0.45;
                lastPt.z += Math.floor(idx / 3) * 0.45;
            }
            av.path = newPath;
            av.currentZone = targetZone;
        }
    });

    // إزالة شخصيات الموظفين الذين أغلقوا البرنامج
    activeAvatars.forEach((av, uname) => {
        if (!seen.has(uname)) {
            scene.remove(av.group);
            activeAvatars.delete(uname);
        }
    });
}

// تحديث دالة Presence لإرسال الشخصية والغرفة الحالية مع كل حركة
const _origSetupPresence = setupPresenceChannel;
setupPresenceChannel = function() {
    if (!currentUser) return;
    if (presenceChannel) supabaseClient.removeChannel(presenceChannel);

    presenceChannel = supabaseClient.channel('warehouse-online-presence', {
        config: { presence: { key: currentUser.username } }
    });

    presenceChannel
        .on('presence', { event: 'sync' }, () => {
            const state = presenceChannel.presenceState();
            const users = [];
            Object.values(state).forEach(arr => {
                if (arr && arr.length) users.push(arr[0]);
            });

            document.getElementById('online-count-text').textContent = `${users.length} متصل`;
            const listEl = document.getElementById('presence-list');
            listEl.innerHTML = users.length ? '' : '<div class="empty-msg">لا يوجد متصلون</div>';

            users.forEach(u => {
                const row = document.createElement('div');
                row.className = 'presence-user-row';
                row.innerHTML = `
                    <div class="presence-user-top">
                        <span class="live-dot"></span>
                        <span>${u.display_name} ${u.username === currentUser.username ? '(أنت)' : ''}</span>
                    </div>
                    <div class="presence-activity">${u.activity || 'متصل الآن'}</div>
                `;
                listEl.appendChild(row);
            });

            syncAvatarsFromPresence(users);
        })
        .subscribe(async (status) => {
            if (status === 'SUBSCRIBED') {
                await broadcastMyPresence();
            }
        });
};

function broadcastMyPresence() {
    if (!presenceChannel || !currentUser) return;
    return presenceChannel.track({
        username: currentUser.username,
        display_name: currentUser.display_name,
        activity: currentActivityText,
        zone: myCurrentZone,
        avatar: currentUser.avatar || DEFAULT_AVATAR,
        show_avatar: hasPerm('show_avatar'),
        online_at: new Date().toISOString()
    });
}

updateMyActivity = function(activityText, newZone = null) {
    currentActivityText = activityText;
    if (newZone) myCurrentZone = newZone;
    broadcastMyPresence();
};

// ربط أزرار التنقل بين الغرف بتحريك الشخصية عبر الأبواب
document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const z = btn.dataset.view;
        updateMyActivity(`ينتقل إلى: ${btn.textContent.trim()}`, z);
    });
});

// ربط فتح أي طابق بتحريك الشخصية إلى غرفته
const _origOpenDrawer2 = openShelfDrawer;
openShelfDrawer = function(shelfId) {
    _origOpenDrawer2(shelfId);
    const entry = shelfRegistry.get(shelfId);
    const z = entry && entry.room === 'المستودع 2' ? 'room2' : 'room1';
    updateMyActivity(`يتصفح الطابق ${shelfId}`, z);
};

// تحديث زر تخصيص الشخصية حسب الصلاحية
const _origApplyPerms = applyPermissionsUI;
applyPermissionsUI = function() {
    _origApplyPerms();
    const avBtn = document.getElementById('open-avatar-btn');
    if (avBtn) avBtn.classList.toggle('hidden', !hasPerm('show_avatar'));
    broadcastMyPresence();
};

// --- استوديو تخصيص الشخصية وحفظها في Supabase ---
const avatarModal = document.getElementById('avatar-modal');

function fillAvatarForm(cfg) {
    const c = { ...DEFAULT_AVATAR, ...(cfg || {}) };
    document.getElementById('av-gender').value = c.gender;
    document.getElementById('av-hair-style').value = c.hairStyle;
    document.getElementById('av-skin').value = c.skin;
    document.getElementById('av-hair-color').value = c.hairColor;
    document.getElementById('av-shirt-color').value = c.shirtColor;
    document.getElementById('av-pants-color').value = c.pantsColor;
    document.getElementById('av-accessory').value = c.accessory;
}

document.getElementById('open-avatar-btn').addEventListener('click', () => {
    fillAvatarForm(currentUser?.avatar);
    avatarModal.classList.remove('hidden');
});
document.getElementById('close-avatar-modal').addEventListener('click', () => avatarModal.classList.add('hidden'));
document.getElementById('cancel-avatar-btn').addEventListener('click', () => avatarModal.classList.add('hidden'));

document.querySelectorAll('button[data-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
        const preset = AVATAR_PRESETS[btn.dataset.preset];
        if (preset) fillAvatarForm(preset);
    });
});

document.getElementById('save-avatar-btn').addEventListener('click', async () => {
    if (!currentUser) return;
    const newAvatar = {
        gender: document.getElementById('av-gender').value,
        hairStyle: document.getElementById('av-hair-style').value,
        skin: document.getElementById('av-skin').value,
        hairColor: document.getElementById('av-hair-color').value,
        shirtColor: document.getElementById('av-shirt-color').value,
        pantsColor: document.getElementById('av-pants-color').value,
        accessory: document.getElementById('av-accessory').value
    };

    const { error } = await supabaseClient
        .from('warehouse_users')
        .update({ avatar: newAvatar })
        .eq('id', currentUser.id);

    if (error) {
        showToast('فشل حفظ الشخصية: ' + error.message, 'error');
        return;
    }

    currentUser.avatar = newAvatar;
    await broadcastMyPresence();
    avatarModal.classList.add('hidden');
   showToast('تم حفظ وتحديث شخصيتك للجميع!', 'success');

});

// ==========================================
// 12. حلقة التشغيل الرئيسية (مع تحريك الشخصيات وفتح/إغلاق الأبواب تلقائياً)
// ==========================================
const clock = new THREE.Clock();

function animate() {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.getElapsedTime();

    ceilingFans.forEach(fan => {
        fan.rotation.y += 0.03;
    });

    if (cameraAnim) {
        cameraAnim.progress += 0.045;
        const p = Math.min(cameraAnim.progress, 1);
        const ease = 1 - Math.pow(1 - p, 3);
        camera.position.lerpVectors(cameraAnim.startPos, cameraAnim.endPos, ease);
        controls.target.lerpVectors(cameraAnim.startTarget, cameraAnim.endTarget, ease);
        if (p >= 1) cameraAnim = null;
    }

    highlightedShelves.forEach(shelfId => {
        const entry = shelfRegistry.get(shelfId);
        if (entry) {
            entry.material.emissiveIntensity = 0.4 + Math.sin(t * 6) * 0.35;
        }
    });

    if (pathCurve && pathPulseMesh) {
        const u = (t * 0.25) % 1;
        pathCurve.getPointAt(u, pathPulseMesh.position);
    }

        // تحريك شخصيات الموظفين بسلاسة (خطوة بخطوة + دوران ناعم + تسارع وتباطؤ)
    const maxWalkSpeed = 2.45;
    const smoothLerp = (rate) => 1 - Math.exp(-rate * dt);

    activeAvatars.forEach(av => {
        if (av.walkPhase === undefined) av.walkPhase = 0;
        if (av.currentSpeed === undefined) av.currentSpeed = 0;

        if (av.path && av.path.length > 0) {
            const isFinalNode = av.path.length === 1;
            const target = av.path[0];
            const dx = target.x - av.group.position.x;
            const dz = target.z - av.group.position.z;
            const dist = Math.hypot(dx, dz);

            // عند النقاط الوسطية ننعطف بنعومة قبل الوصول التام لمنع التوقف عند الزوايا
            const reachRadius = isFinalNode ? 0.06 : 0.38;

            if (dist <= reachRadius) {
                if (isFinalNode) {
                    av.group.position.x = target.x;
                    av.group.position.z = target.z;
                }
                av.path.shift();
            } else {
                // تسارع ناعم في البداية وتباطؤ تدريجي عند الاقتراب من الوجهة النهائية
                const desiredSpeed = isFinalNode && dist < 0.9
                    ? Math.max(0.55, maxWalkSpeed * (dist / 0.9))
                    : maxWalkSpeed;
                av.currentSpeed += (desiredSpeed - av.currentSpeed) * smoothLerp(7);

                const step = Math.min(dist, av.currentSpeed * dt);
                const nx = dx / dist;
                const nz = dz / dist;

                av.group.position.x += nx * step;
                av.group.position.z += nz * step;

                // دوران سلس نحو اتجاه المشي بأقصر زاوية (بدون قفز مفاجئ)
                const targetAngle = Math.atan2(nx, nz);
                let angleDiff = targetAngle - av.group.rotation.y;
                while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
                while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;
                av.group.rotation.y += angleDiff * smoothLerp(11);

                // ربط حركة القدمين واليدين بالمسافة الفعلية المقطوعة (خطوة بخطوة)
                av.walkPhase += step * 5.2;
                const speedRatio = Math.min(1, av.currentSpeed / maxWalkSpeed);
                const swing = Math.sin(av.walkPhase) * 0.65 * speedRatio;

                av.limbs.leftLegPivot.rotation.x = swing;
                av.limbs.rightLegPivot.rotation.x = -swing;
                av.limbs.leftArmPivot.rotation.x = -swing * 0.8;
                av.limbs.rightArmPivot.rotation.x = swing * 0.8;

                // ارتداد خفيف واقعي مع كل خطوة
                av.group.position.y = Math.abs(Math.sin(av.walkPhase)) * 0.055 * speedRatio;
            }
        } else {
            // تهدئة ناعمة لوضع الوقوف الطبيعي
            const damp = smoothLerp(10);
            av.currentSpeed *= (1 - damp);
            av.limbs.leftLegPivot.rotation.x *= (1 - damp);
            av.limbs.rightLegPivot.rotation.x *= (1 - damp);
            av.limbs.leftArmPivot.rotation.x *= (1 - damp);
            av.limbs.rightArmPivot.rotation.x *= (1 - damp);
            av.group.position.y *= (1 - damp);
        }
    });

    // فتح وإغلاق الأبواب بسلاسة مسبقة قبل وصول الشخصية للباب
    const doorLerp = smoothLerp(7.5);
    warehouseDoors.forEach(door => {
        let someoneNear = false;
        activeAvatars.forEach(av => {
            const d = Math.hypot(av.group.position.x - door.worldPos.x, av.group.position.z - door.worldPos.z);
            if (d < 2.35) someoneNear = true;
        });
        const targetAngle = someoneNear ? Math.PI * 0.52 : 0;
        door.currentAngle += (targetAngle - door.currentAngle) * doorLerp;
        door.pivot.rotation.y = door.currentAngle;
    });


    controls.update();
    renderer.render(scene, camera);
}

// ==========================================
// 13. البحث والفلترة داخل الطابق + توسيع الدرج + التنقل بين الرفوف بزر Enter
// ==========================================
const drawerSearchInput = document.getElementById('drawer-search-input');
const drawerClearSearch = document.getElementById('drawer-clear-search');
const drawerFilterSelect = document.getElementById('drawer-filter-select');
const drawerExpandBtn = document.getElementById('drawer-expand-btn');
const toggleManualBtn = document.getElementById('toggle-manual-btn');
const drawerManualBox = document.getElementById('drawer-manual-box');

drawerExpandBtn.addEventListener('click', () => {
    shelfDrawer.classList.toggle('expanded');
    drawerExpandBtn.textContent = shelfDrawer.classList.contains('expanded') ? '⤡' : '⤢';
});

toggleManualBtn.addEventListener('click', () => {
    drawerManualBox.classList.toggle('hidden');
});

// تحديث شارة اسم الطابق وتصفير البحث الداخلي عند فتح أي طابق
const _origOpenShelfForPro = openShelfDrawer;
openShelfDrawer = function(shelfId) {
    const iconEl = document.getElementById('drawer-shelf-icon');
    if (iconEl) iconEl.textContent = shelfId;
    if (drawerSearchInput) drawerSearchInput.value = '';
    if (drawerClearSearch) drawerClearSearch.classList.add('hidden');
    if (drawerFilterSelect) drawerFilterSelect.value = 'all';
    _origOpenShelfForPro(shelfId);
};

// تطبيق البحث الداخلي والفلترة على قائمة الشحنات داخل الطابق
function applyDrawerLocalFilter() {
    const q = (drawerSearchInput?.value || '').trim().toLowerCase();
    const filterMode = drawerFilterSelect?.value || 'all';
    if (drawerClearSearch) drawerClearSearch.classList.toggle('hidden', !q);

    const cards = shelfShipmentsList.querySelectorAll('.shipment-card');
    let visibleCount = 0;

    cards.forEach(card => {
        const text = card.textContent.toLowerCase();
        const matchQ = !q || text.includes(q);
        let matchMode = true;
        if (filterMode === 'deep') matchMode = Boolean(card.querySelector('.badge-deep'));
        else if (filterMode === 'aging') matchMode = card.classList.contains('aging');
        else if (filterMode === 'returned') matchMode = Boolean(card.querySelector('.badge-returned'));
        else if (filterMode === 'unknown') matchMode = Boolean(card.querySelector('.badge-unknown'));

        const show = matchQ && matchMode;
        card.classList.toggle('hidden', !show);
        if (show) visibleCount++;
    });

    let emptyFilterMsg = shelfShipmentsList.querySelector('.local-empty-msg');
    if (cards.length > 0 && visibleCount === 0) {
        if (!emptyFilterMsg) {
            emptyFilterMsg = document.createElement('div');
            emptyFilterMsg.className = 'empty-msg local-empty-msg';
            emptyFilterMsg.textContent = 'لا توجد طرود مطابقة للبحث داخل هذا الطابق';
            shelfShipmentsList.appendChild(emptyFilterMsg);
        }
    } else if (emptyFilterMsg) {
        emptyFilterMsg.remove();
    }
}

drawerSearchInput.addEventListener('input', applyDrawerLocalFilter);
drawerFilterSelect.addEventListener('change', applyDrawerLocalFilter);
drawerClearSearch.addEventListener('click', () => {
    drawerSearchInput.value = '';
    applyDrawerLocalFilter();
});

// التنقل الدائري بين الرفوف المطابقة للبحث عند الضغط على Enter
let enterShelfIndex = -1;

searchInput.addEventListener('input', () => {
    enterShelfIndex = -1;
});

function cycleNextMatchedShelf() {
    const pills = Array.from(document.querySelectorAll('#client-card-shelves .shelf-pill'));
    if (!pills.length) return;

    enterShelfIndex = (enterShelfIndex + 1) % pills.length;
    pills.forEach((p, i) => p.classList.toggle('active-pill', i === enterShelfIndex));

    const targetPill = pills[enterShelfIndex];
    const shelfId = targetPill.textContent.trim();
    focusOnShelf(shelfId);
    openShelfDrawer(shelfId);

    const hintEl = document.getElementById('enter-hint-bar');
    if (hintEl) {
        hintEl.innerHTML = `الرف الحالي: <strong>${shelfId}</strong> (${enterShelfIndex + 1} من ${pills.length}) — اضغط <strong>Enter</strong> للتالي`;
    }
}

searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        const pills = document.querySelectorAll('#client-card-shelves .shelf-pill');
        if (pills.length > 0) {
            e.preventDefault();
            cycleNextMatchedShelf();
        }
    }
});

window.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (document.activeElement === searchInput) return;
    if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(document.activeElement.tagName)) return;
    if (!dialogModal.classList.contains('hidden') || !editModal.classList.contains('hidden')) return;
    if (clientCard.classList.contains('hidden')) return;

    const pills = document.querySelectorAll('#client-card-shelves .shelf-pill');
    if (pills.length > 0) {
        e.preventDefault();
        cycleNextMatchedShelf();
    }
});

// ==========================================
// 14. حزمة التطويرات الشاملة (10 ميزات متكاملة)
//     الوضع الليلي + Bulk Actions + الصور + التسليم بالستيكر AI
//     + رادار الناقصة + المتابعة + دليل العملاء + الأداء + التحليلات + النسخ الاحتياطي
// ==========================================

function escHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
}

// ------------------------------------------
// 1. الوضع الليلي / الداكن (Dark Mode — متاح للجميع + تحديث المشهد 3D)
// ------------------------------------------
const themeToggleBtn = document.getElementById('theme-toggle-btn');

function applyTheme(isDark) {
    document.body.classList.toggle('dark-mode', isDark);
    if (themeToggleBtn) {
        themeToggleBtn.textContent = isDark ? '☀️' : '🌙';
        themeToggleBtn.title = isDark ? 'التبديل للوضع النهاري' : 'التبديل للوضع الليلي';
    }
    localStorage.setItem('warehouse_theme', isDark ? 'dark' : 'light');

    if (typeof scene !== 'undefined' && scene) {
        const bgHex = isDark ? 0x0b1120 : 0xeef2f6;
        scene.background = new THREE.Color(bgHex);
        if (scene.fog) scene.fog.color.setHex(bgHex);
    }
    if (typeof hemiLight !== 'undefined' && hemiLight) {
        hemiLight.intensity = isDark ? 0.52 : 1.08;
    }
    if (typeof dirLight !== 'undefined' && dirLight) {
        dirLight.intensity = isDark ? 0.45 : 0.85;
    }

    const analyticsEl = document.getElementById('analytics-modal');
    if (analyticsEl && !analyticsEl.classList.contains('hidden')) {
        renderAnalyticsCharts();
    }
}

if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => {
        applyTheme(!document.body.classList.contains('dark-mode'));
    });
}
applyTheme(localStorage.getItem('warehouse_theme') === 'dark');

// ------------------------------------------
// 2. إرفاق وضغط وعرض صور حالة الطرد الحقيقية
// ------------------------------------------
let pendingManualPhoto = null;
let pendingEditPhoto = null;
let isManualFormSubmitting = false;

function compressImageToDataUrl(file, maxWidth = 720, quality = 0.65) {
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (ev) => {
            const img = new Image();
            img.onload = () => {
                const scale = Math.min(1, maxWidth / Math.max(img.width, img.height));
                const w = Math.round(img.width * scale);
                const h = Math.round(img.height * scale);
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                canvas.getContext('2d').drawImage(img, 0, 0, w, h);
                resolve(canvas.toDataURL('image/jpeg', quality));
            };
            img.onerror = () => resolve(null);
            img.src = ev.target.result;
        };
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
    });
}

const mPhotoInput = document.getElementById('m-photo-input');
const mPhotoStatus = document.getElementById('m-photo-status');
if (mPhotoInput) {
    mPhotoInput.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) { pendingManualPhoto = null; mPhotoStatus.textContent = 'لم يتم اختيار صورة'; return; }
        mPhotoStatus.textContent = 'جاري ضغط الصورة...';
        pendingManualPhoto = await compressImageToDataUrl(file);
        mPhotoStatus.textContent = pendingManualPhoto ? `تم إرفاق: ${file.name}` : 'تعذر قراءة الصورة';
    });
}

const editPhotoInput = document.getElementById('edit-photo-input');
const editPhotoStatus = document.getElementById('edit-photo-status');
if (editPhotoInput) {
    editPhotoInput.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) { pendingEditPhoto = null; editPhotoStatus.textContent = 'لا توجد صورة جديدة'; return; }
        editPhotoStatus.textContent = 'جاري ضغط الصورة...';
        pendingEditPhoto = await compressImageToDataUrl(file);
        editPhotoStatus.textContent = pendingEditPhoto ? `سيتم حفظ: ${file.name}` : 'تعذر قراءة الصورة';
    });
}

const manualFormEl = document.getElementById('manual-add-form');
if (manualFormEl) {
    manualFormEl.addEventListener('submit', () => {
        isManualFormSubmitting = true;
        setTimeout(() => { isManualFormSubmitting = false; }, 1200);
    }, true);
}

const editFormEl = document.getElementById('edit-shipment-form');
if (editFormEl) {
    editFormEl.addEventListener('submit', async () => {
        const photoToSave = pendingEditPhoto;
        const targetId = document.getElementById('edit-id').value;
        if (!photoToSave || !targetId) return;
        pendingEditPhoto = null;
        if (editPhotoInput) editPhotoInput.value = '';
        if (editPhotoStatus) editPhotoStatus.textContent = 'لا توجد صورة جديدة';

        setTimeout(async () => {
            const { error } = await supabaseClient
                .from('shipments')
                .update({ photo_url: photoToSave })
                .eq('id', targetId);
            if (!error) {
                showToast('تم حفظ صورة الطرد بنجاح', 'success');
                await fetchAllData();
            } else {
                showToast('تعذر حفظ الصورة — تأكد من إضافة عمود photo_url في Supabase', 'error');
            }
        }, 450);
    });
}

const _origOpenEditPro = openEditShipmentModal;
openEditShipmentModal = function(item) {
    pendingEditPhoto = null;
    if (editPhotoInput) editPhotoInput.value = '';
    if (editPhotoStatus) {
        editPhotoStatus.textContent = item.photo_url
            ? 'توجد صورة مرفقة حالياً — اختر صورة لاستبدالها'
            : 'لا توجد صورة مرفقة';
    }
    _origOpenEditPro(item);
};

const photoViewerModal = document.getElementById('photo-viewer-modal');
function openPhotoViewer(title, url) {
    if (!url || !photoViewerModal) return;
    document.getElementById('photo-viewer-title').textContent = title || 'صورة حالة الطرد';
    document.getElementById('photo-viewer-img').src = url;
    photoViewerModal.classList.remove('hidden');
}
document.getElementById('close-photo-viewer').addEventListener('click', () => photoViewerModal.classList.add('hidden'));

document.addEventListener('click', (e) => {
    const pBtn = e.target.closest('button[data-photo-id]');
    if (!pBtn) return;
    const pid = pBtn.dataset.photoId;
    const item = shipments.find(s => s.id === pid) || archive.find(a => a.id === pid);
    if (item && item.photo_url) {
        openPhotoViewer(`صورة الطرد: ${item.pkg_code || item.tracking_number}`, item.photo_url);
    }
});

// ------------------------------------------
// 3. العمليات الجماعية داخل الطابق (Bulk Actions) + دمج الصور في بطاقات الدرج
// ------------------------------------------
const bulkSelectedIds = new Set();
const bulkBar = document.getElementById('bulk-actions-bar');
const bulkSelectAllCb = document.getElementById('bulk-select-all-cb');
const bulkCountEl = document.getElementById('bulk-selected-count');

function updateBulkBarUI() {
    if (!bulkBar) return;
    const hasItems = shipments.some(s => s.shelf_id === currentShelfId);
    bulkBar.classList.toggle('hidden', !hasItems);

    // تنظيف أي معرفات لم تعد موجودة في الطابق الحالي
    bulkSelectedIds.forEach(id => {
        const exists = shipments.some(s => s.id === id && s.shelf_id === currentShelfId);
        if (!exists) bulkSelectedIds.delete(id);
    });

    bulkCountEl.textContent = `${bulkSelectedIds.size} محدد`;
    const visibleCbs = Array.from(shelfShipmentsList.querySelectorAll('.shipment-card:not(.hidden) .bulk-item-cb'));
    bulkSelectAllCb.checked = visibleCbs.length > 0 && visibleCbs.every(cb => cb.checked);
}

const _origOpenShelfBulk = openShelfDrawer;
openShelfDrawer = function(shelfId) {
    bulkSelectedIds.clear();
    _origOpenShelfBulk(shelfId);
};

// إعادة تعريف رسم بطاقات الدرج لإضافة Checkboxes + زر عرض الصورة + تمييز البحث الأخضر
renderDrawerList = function() {
    const rawItems = shipments.filter(s => s.shelf_id === currentShelfId);
    const totals = calculateUniqueTotals(rawItems);

    drawerCount.textContent = rawItems.length;
    drawerWeight.textContent = `${totals.totalWeight.toFixed(2)} kg`;
    drawerCbm.textContent = `${totals.totalCbm.toFixed(4)} CBM`;
    shelfShipmentsList.innerHTML = '';

    if (rawItems.length === 0) {
        shelfShipmentsList.innerHTML = '<div class="empty-msg">الطابق فارغ حالياً</div>';
        updateBulkBarUI();
        return;
    }

    const q = (document.getElementById('search-input')?.value || '').trim().toLowerCase();
    const isMatch = (item) => {
        if (!q || ALL_SHELVES.map(x => x.toLowerCase()).includes(q)) return false;
        return (
            (item.client_name && item.client_name.toLowerCase().includes(q)) ||
            (item.client_code && item.client_code.toLowerCase().includes(q)) ||
            (item.tracking_number && item.tracking_number.toLowerCase().includes(q)) ||
            (item.pkg_code && item.pkg_code.toLowerCase().includes(q))
        );
    };

    const items = [...rawItems].sort((a, b) => Number(isMatch(b)) - Number(isMatch(a)));

    items.forEach(item => {
        const aging = isAging(item.created_at);
        const multi = getMultiPkgStatus(item.tracking_number, item.pkg_total);
        const isDeep = item.notes && (item.notes.includes('الوضع العميق') || item.notes.includes('استخراج عميق'));
        const isUnknown = (item.tracking_number || '').startsWith('UNKNOWN-') || (item.notes && item.notes.includes('غير معلوم'));
        const isReturned = item.packaging_type === 'راجع' || (item.notes && item.notes.includes('راجع للمخزن'));
        const matched = isMatch(item);

        const card = document.createElement('div');
        card.className = `shipment-card ${aging ? 'aging' : ''} ${matched ? 'search-match' : ''}`;
        card.innerHTML = `
            <div class="shipment-top-row">
                <input type="checkbox" class="bulk-item-cb" data-bid="${item.id}" ${bulkSelectedIds.has(item.id) ? 'checked' : ''} title="تحديد للعملية الجماعية">
                <div class="shipment-code">${escHtml(item.pkg_code || item.tracking_number)}</div>
                ${matched ? `<span class="badge-match">مطابق للبحث</span>` : ''}
                ${isReturned ? `<span class="badge-returned">راجع للمخزن</span>` : ''}
                ${isUnknown ? `<span class="badge-unknown">غير معلوم</span>` : ''}
                ${isDeep ? `<span class="badge-deep">أُدخلت بالوضع العميق</span>` : ''}
                ${multi ? `<span class="${multi.cls}">${multi.text}</span>` : ''}
                ${aging ? `<span class="badge badge-danger">متأخرة</span>` : ''}
            </div>
            <div class="shipment-client">${escHtml(item.client_name || 'بدون اسم')} ${item.client_code ? `(${escHtml(item.client_code)})` : ''}</div>
            <div class="shipment-specs">
                <span class="spec-chip">${Number(item.weight_kg || 0)} kg</span>
                <span class="spec-chip">${Number(item.cbm || 0)} CBM</span>
                <span class="spec-chip">طرد ${escHtml(item.pkg_sequence || '1/1')}</span>
                <span class="spec-chip">${escHtml(item.packaging_type || 'كيس')}</span>
                ${item.photo_url ? `<button type="button" class="shipment-photo-btn" data-photo-id="${item.id}">📸 عرض الصورة</button>` : ''}
            </div>
            ${item.shipping_type || item.goods_type ? `<div class="shipment-meta">${escHtml(item.shipping_type || '')} ${item.goods_type ? `| ${escHtml(item.goods_type)}` : ''}</div>` : ''}
            ${item.notes ? `<div class="shipment-meta">ملاحظة: ${escHtml(item.notes)}</div>` : ''}
            <div class="shipment-meta">أُدخلت: ${formatDate(item.created_at)}</div>
            <div class="shipment-actions">
                <button class="btn btn-edit" data-action="edit" data-id="${item.id}">تعديل</button>
                <button class="btn btn-whatsapp" data-action="wa" data-id="${item.id}">واتساب</button>
                <button class="btn btn-warning" data-action="move" data-id="${item.id}">نقل</button>
                <button class="btn btn-success" data-action="deliver" data-id="${item.id}">تسليم</button>
                <button class="btn btn-danger" data-action="delete" data-id="${item.id}">حذف</button>
            </div>
        `;
        shelfShipmentsList.appendChild(card);
    });

    if (typeof applyDrawerLocalFilter === 'function') applyDrawerLocalFilter();
    updateBulkBarUI();
};

shelfShipmentsList.addEventListener('change', (e) => {
    const cb = e.target.closest('.bulk-item-cb');
    if (!cb) return;
    if (cb.checked) bulkSelectedIds.add(cb.dataset.bid);
    else bulkSelectedIds.delete(cb.dataset.bid);
    updateBulkBarUI();
});

bulkSelectAllCb.addEventListener('change', () => {
    const visibleCbs = Array.from(shelfShipmentsList.querySelectorAll('.shipment-card:not(.hidden) .bulk-item-cb'));
    visibleCbs.forEach(cb => {
        cb.checked = bulkSelectAllCb.checked;
        if (cb.checked) bulkSelectedIds.add(cb.dataset.bid);
        else bulkSelectedIds.delete(cb.dataset.bid);
    });
    updateBulkBarUI();
});

document.getElementById('bulk-cancel-btn').addEventListener('click', () => {
    bulkSelectedIds.clear();
    shelfShipmentsList.querySelectorAll('.bulk-item-cb').forEach(cb => { cb.checked = false; });
    updateBulkBarUI();
});

document.getElementById('bulk-wa-btn').addEventListener('click', () => {
    const selected = shipments.filter(s => bulkSelectedIds.has(s.id));
    if (!selected.length) { showToast('حدد طرداً واحداً على الأقل أولاً', 'warning'); return; }
    copyWhatsAppMessage(selected, selected[0].client_name, selected[0].client_code);
});

document.getElementById('bulk-deliver-btn').addEventListener('click', async () => {
    if (!hasPerm('deliver')) { showToast('ليس لديك صلاحية التسليم', 'error'); return; }
    const selected = shipments.filter(s => bulkSelectedIds.has(s.id));
    if (!selected.length) { showToast('حدد طرداً واحداً على الأقل أولاً', 'warning'); return; }

    const ok = await openCustomDialog({
        title: 'تسليم جماعي للطرود المحددة',
        message: `هل تريد تسليم ${selected.length} طرد دفعة واحدة ونقلها إلى الأرشيف؟`,
        type: 'success',
        confirmText: `نعم، تسليم (${selected.length})`,
        cancelText: 'إلغاء'
    });
    if (!ok) return;

    const ids = selected.map(s => s.id);
    const nowIso = new Date().toISOString();
    const { error } = await supabaseClient
        .from('shipments')
        .update({ status: 'delivered', delivered_at: nowIso })
        .in('id', ids);

    if (error) { showToast(`خطأ في التسليم الجماعي: ${error.message}`, 'error'); return; }

    const actor = currentUser ? currentUser.display_name : 'النظام';
    const auditRows = selected.map(item => ({
        action_type: 'تسليم',
        tracking_number: item.tracking_number || '',
        pkg_code: item.pkg_code || '',
        client_code: item.client_code || '',
        client_name: item.client_name || '',
        from_shelf: item.shelf_id || '',
        to_shelf: '',
        details: `تسليم جماعي (${selected.length} طرود) — بواسطة: ${actor}`
    }));
    await supabaseClient.from('audit_logs').insert(auditRows);

    if (typeof liveSyncChannel !== 'undefined' && liveSyncChannel) {
        liveSyncChannel.send({
            type: 'broadcast',
            event: 'warehouse_action',
            payload: { actor, actorUsername: currentUser?.username || '', actionType: 'تسليم جماعي', pkgCode: `${selected.length} طرد`, toShelf: currentShelfId }
        });
    }

    bulkSelectedIds.clear();
    showToast(`تم تسليم ${selected.length} طرد دفعة واحدة!`, 'success');
    await fetchAllData();
});

document.getElementById('bulk-move-btn').addEventListener('click', async () => {
    if (!hasPerm('move')) { showToast('ليس لديك صلاحية النقل', 'error'); return; }
    const selected = shipments.filter(s => bulkSelectedIds.has(s.id));
    if (!selected.length) { showToast('حدد طرداً واحداً على الأقل أولاً', 'warning'); return; }

    const shelfOptions = ALL_SHELVES.map(sh => ({
        value: sh, label: `${sh} — ${shelfRegistry.get(sh)?.room || ''}`
    }));
    const target = await openCustomDialog({
        title: `نقل جماعي (${selected.length} طرد)`,
        message: 'اختر الطابق الجديد لنقل جميع الطرود المحددة إليه:',
        type: 'warning',
        mode: 'select',
        defaultValue: currentShelfId,
        options: shelfOptions,
        confirmText: 'نقل الكل الآن',
        cancelText: 'إلغاء'
    });
    if (!target || target === currentShelfId) return;

    const ids = selected.map(s => s.id);
    const { error } = await supabaseClient
        .from('shipments')
        .update({ shelf_id: target })
        .in('id', ids);

    if (error) { showToast(`خطأ في النقل الجماعي: ${error.message}`, 'error'); return; }

    const actor = currentUser ? currentUser.display_name : 'النظام';
    const auditRows = selected.map(item => ({
        action_type: 'نقل',
        tracking_number: item.tracking_number || '',
        pkg_code: item.pkg_code || '',
        client_code: item.client_code || '',
        client_name: item.client_name || '',
        from_shelf: item.shelf_id || '',
        to_shelf: target,
        details: `نقل جماعي من ${item.shelf_id} إلى ${target} — بواسطة: ${actor}`
    }));
    await supabaseClient.from('audit_logs').insert(auditRows);

    if (typeof liveSyncChannel !== 'undefined' && liveSyncChannel) {
        liveSyncChannel.send({
            type: 'broadcast',
            event: 'warehouse_action',
            payload: { actor, actorUsername: currentUser?.username || '', actionType: 'نقل جماعي', pkgCode: `${selected.length} طرد`, toShelf: target }
        });
    }

    bulkSelectedIds.clear();
    showToast(`تم نقل ${selected.length} طرد إلى ${target}`, 'success');
    await fetchAllData();
});

// ربط حفظ الصورة اليدوية + تنبيه اكتمال الشحنة متعددة الطرود عند أي إدخال
const _origSaveShipmentPro = saveShipmentToDB;
saveShipmentToDB = async function(record) {
    if (isManualFormSubmitting && pendingManualPhoto && !record.photo_url) {
        record.photo_url = pendingManualPhoto;
    }

    const trkUpper = String(record.tracking_number || '').trim().toUpperCase();
    const prevCount = trkUpper
        ? [...shipments, ...archive].filter(s => (s.tracking_number || '').toUpperCase() === trkUpper).length
        : 0;

    const res = await _origSaveShipmentPro(record);

    if (res && res.ok) {
        if (isManualFormSubmitting) {
            pendingManualPhoto = null;
            if (mPhotoInput) mPhotoInput.value = '';
            if (mPhotoStatus) mPhotoStatus.textContent = 'لم يتم اختيار صورة';
            isManualFormSubmitting = false;
        }

        const totalNeeded = Math.max(Number(record.pkg_total) || 0, parseSequence(record.pkg_sequence).total || 0);
        if (totalNeeded > 1 && trkUpper && !trkUpper.startsWith('UNKNOWN-') && !trkUpper.startsWith('RETURN-')) {
            const nowCount = [...shipments, ...archive].filter(s => (s.tracking_number || '').toUpperCase() === trkUpper).length;
            if (prevCount < totalNeeded && nowCount >= totalNeeded) {
                showToast(`🎉 اكتملت الشحنة (${trkUpper}) بالكامل (${nowCount}/${totalNeeded})! جاهزة لإبلاغ العميل ${record.client_name || ''}`, 'success');
            }
        }
    }
    return res;
};

// ------------------------------------------
// 4. التسليم الذكي عن طريق الستيكرات (AI + QR Delivery)
// ------------------------------------------
const aiDeliverModal = document.getElementById('ai-deliver-modal');
const aiDeliverInput = document.getElementById('ai-deliver-input');
const aiDeliverStatus = document.getElementById('ai-deliver-status');
const aiDeliverResults = document.getElementById('ai-deliver-results');

document.getElementById('open-ai-deliver-btn').addEventListener('click', () => {
    if (!hasPerm('deliver')) { showToast('ليس لديك صلاحية تسليم الشحنات', 'error'); return; }
    aiDeliverStatus.textContent = '';
    aiDeliverResults.innerHTML = '';
    aiDeliverModal.classList.remove('hidden');
});
document.getElementById('close-ai-deliver-modal').addEventListener('click', () => aiDeliverModal.classList.add('hidden'));

async function executeSingleDeliverByItem(item, notePrefix = 'تسليم تلقائي عبر مسح الستيكر (AI + QR)') {
    const { error } = await supabaseClient
        .from('shipments')
        .update({ status: 'delivered', delivered_at: new Date().toISOString() })
        .eq('id', item.id);

    if (error) return { ok: false, msg: error.message };

    await logAudit('تسليم', {
        tracking_number: item.tracking_number,
        pkg_code: item.pkg_code,
        client_code: item.client_code,
        client_name: item.client_name,
        from_shelf: item.shelf_id,
        details: notePrefix
    });
    await fetchAllData();
    return { ok: true };
}

function appendDeliverResultCard({ previewUrl, title, badgeText, badgeCls, desc, extraHtml = '' }) {
    const card = document.createElement('div');
    card.className = 'failed-card';
    card.innerHTML = `
        <img src="${previewUrl}" class="failed-thumb" alt="sticker">
        <div class="failed-info">
            <div class="shipment-top-row">
                <strong>${escHtml(title)}</strong>
                <span class="${badgeCls}">${escHtml(badgeText)}</span>
            </div>
            <div class="shipment-meta">${desc}</div>
            ${extraHtml}
        </div>
    `;
    aiDeliverResults.prepend(card);
}

aiDeliverInput.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files);
    if (!files.length) return;
    aiDeliverResults.innerHTML = '';
    let deliveredCount = 0;

    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        aiDeliverStatus.textContent = `جاري فحص ومطابقة الستيكر ${i + 1} من ${files.length}...`;

        const { qrText, previewUrl, origBase64, enhancedBase64 } = await preprocessStickerImage(file);
        let tracking = String(qrText || '').trim().toUpperCase();
        let pkgCode = '';
        let seqStr = '1/1';
        let clientName = '';

        // محاولة المطابقة الفورية عبر QR بدون استهلاك API
        let directMatch = null;
        if (tracking) {
            directMatch = shipments.find(s =>
                (s.pkg_code || '').toUpperCase() === tracking ||
                (s.tracking_number || '').toUpperCase() === tracking
            );
        }

        if (!directMatch && origBase64) {
            if (!geminiApiKey) {
                appendDeliverResultCard({
                    previewUrl, title: file.name, badgeText: 'يتطلب مفتاح AI', badgeCls: 'badge-danger',
                    desc: 'لم يُقرأ QR مباشر — يرجى إدخال مفتاح Gemini API في الإعدادات لتحليل الستيكر.'
                });
                continue;
            }
            try {
                let aiData = await callGeminiVision({ origBase64, enhancedBase64, qrText, isDeepMode: false });
                if (needsDeepRecovery(aiData, qrText)) {
                    const deepData = await callGeminiVision({ origBase64, enhancedBase64, qrText, isDeepMode: true });
                    aiData = { ...aiData, ...Object.fromEntries(Object.entries(deepData || {}).filter(([_, v]) => v !== null && v !== undefined && v !== '')) };
                }
                tracking = String(qrText || aiData.tracking_number || '').trim().toUpperCase();
                seqStr = String(aiData.pkg_sequence || '1/1').trim();
                const seq = parseSequence(seqStr);
                pkgCode = tracking ? buildUniquePkgCode(tracking, aiData.pkg_code, seq) : '';
                clientName = String(aiData.client_name || '').trim();
            } catch (err) {
                appendDeliverResultCard({
                    previewUrl, title: file.name, badgeText: 'خطأ تحليل', badgeCls: 'badge-danger',
                    desc: escHtml(err.message)
                });
                continue;
            }
        }

        if (!tracking) {
            appendDeliverResultCard({
                previewUrl, title: file.name, badgeText: 'غير مقروء', badgeCls: 'badge-danger',
                desc: 'لم يُعثر على رقم تتبع في الصورة — جرّب صورة أوضح أو التسليم اليدوي.'
            });
            continue;
        }

        // البحث عن الطرد داخل المخزن
        let matchItem = directMatch
            || (pkgCode ? shipments.find(s => (s.pkg_code || '').toUpperCase() === pkgCode) : null);

        if (!matchItem) {
            const sameTrk = shipments.filter(s => (s.tracking_number || '').toUpperCase() === tracking);
            if (sameTrk.length === 1) {
                matchItem = sameTrk[0];
            } else if (sameTrk.length > 1) {
                const seq = parseSequence(seqStr);
                matchItem = sameTrk.find(s => s.pkg_sequence === seqStr || Number(s.pkg_index) === seq.index) || null;
                if (!matchItem) {
                    const btnsHtml = sameTrk.map(s =>
                        `<button class="btn btn-success" data-aidel-id="${s.id}" style="margin:3px;">تسليم ${escHtml(s.pkg_code)} (${escHtml(s.shelf_id)})</button>`
                    ).join('');
                    appendDeliverResultCard({
                        previewUrl, title: tracking, badgeText: `متعدد الطرود (${sameTrk.length})`, badgeCls: 'badge-warning',
                        desc: `تم العثور على عدة طرود بنفس رقم التتبع للعميل (${escHtml(sameTrk[0].client_name || clientName)}) — اختر الطرد المطلوب تسليمه:`,
                        extraHtml: `<div style="margin-top:6px;">${btnsHtml}</div>`
                    });
                    continue;
                }
            }
        }

        if (matchItem) {
            const delRes = await executeSingleDeliverByItem(matchItem);
            if (delRes.ok) {
                deliveredCount++;
                appendDeliverResultCard({
                    previewUrl, title: matchItem.pkg_code || matchItem.tracking_number,
                    badgeText: 'تم التسليم بنجاح ✓', badgeCls: 'badge-success',
                    desc: `العميل: <strong>${escHtml(matchItem.client_name || '-')}</strong> | كان في طابق: <strong>${escHtml(matchItem.shelf_id)}</strong> | بواسطة: ${escHtml(currentUser?.display_name || 'النظام')}`
                });
            } else {
                appendDeliverResultCard({
                    previewUrl, title: matchItem.pkg_code, badgeText: 'فشل التحديث', badgeCls: 'badge-danger',
                    desc: escHtml(delRes.msg)
                });
            }
            continue;
        }

        // التحقق هل هو مُسلّم مسبقاً في الأرشيف؟
        const archMatch = archive.find(a =>
            (pkgCode && (a.pkg_code || '').toUpperCase() === pkgCode) ||
            (a.tracking_number || '').toUpperCase() === tracking
        );
        if (archMatch) {
            appendDeliverResultCard({
                previewUrl, title: archMatch.pkg_code || tracking,
                badgeText: 'مُسلّم مسبقاً', badgeCls: 'badge-warning',
                desc: `هذا الطرد موجود بالفعل في الأرشيف وسُلّم بتاريخ: ${formatDate(archMatch.delivered_at)}`
            });
        } else {
            appendDeliverResultCard({
                previewUrl, title: tracking, badgeText: 'غير موجود في المخزن', badgeCls: 'badge-danger',
                desc: `لم يُعثر على شحنة بهذا الرقم (${escHtml(clientName || 'بدون اسم')}) داخل المخزن حالياً.`
            });
        }

        if (i < files.length - 1) await sleep(500);
    }

    aiDeliverInput.value = '';
    aiDeliverStatus.textContent = `اكتمل الفحص: تم تسليم ${deliveredCount} من أصل ${files.length} صورة.`;
    if (deliveredCount > 0) showToast(`تم تسليم ${deliveredCount} طرد بنجاح عبر الستيكر!`, 'success');
});

aiDeliverResults.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-aidel-id]');
    if (!btn) return;
    const item = shipments.find(s => s.id === btn.dataset.aidelId);
    if (!item) return;
    btn.disabled = true;
    const res = await executeSingleDeliverByItem(item);
    if (res.ok) {
        btn.textContent = '✓ تم التسليم';
        btn.className = 'btn btn-secondary';
        showToast(`تم تسليم ${item.pkg_code} بنجاح`, 'success');
    } else {
        btn.disabled = false;
        showToast(res.msg, 'error');
    }
});

// ------------------------------------------
// 5. رادار الشحنات المجزّأة والناقصة (عبر جميع الرفوف)
// ------------------------------------------
const radarModal = document.getElementById('radar-modal');

function computeMultiPkgGroups() {
    const groups = new Map();
    const register = (s, isArchived) => {
        const trk = String(s.tracking_number || '').trim().toUpperCase();
        if (!trk || trk.startsWith('UNKNOWN-') || trk.startsWith('RETURN-')) return;
        const seqInfo = parseSequence(s.pkg_sequence);
        const total = Math.max(Number(s.pkg_total) || 0, seqInfo.total || 0);
        if (!groups.has(trk)) {
            groups.set(trk, {
                tracking: trk,
                clientName: s.client_name || 'بدون اسم',
                clientCode: s.client_code || '',
                maxTotal: total,
                activeItems: [],
                archivedItems: []
            });
        }
        const g = groups.get(trk);
        if (total > g.maxTotal) g.maxTotal = total;
        if (!g.clientName && s.client_name) g.clientName = s.client_name;
        if (isArchived) g.archivedItems.push(s);
        else g.activeItems.push(s);
    };

    shipments.forEach(s => register(s, false));
    archive.forEach(a => register(a, true));

    const multiGroups = [];
    groups.forEach(g => {
        if (g.maxTotal > 1 && g.activeItems.length > 0) {
            const totalFound = g.activeItems.length + g.archivedItems.length;
            const presentIndices = new Set();
            [...g.activeItems, ...g.archivedItems].forEach(x => {
                const idx = Number(x.pkg_index) || parseSequence(x.pkg_sequence).index;
                if (idx >= 1) presentIndices.add(idx);
            });
            const missingIndices = [];
            for (let k = 1; k <= g.maxTotal; k++) {
                if (!presentIndices.has(k)) missingIndices.push(k);
            }
            multiGroups.push({
                ...g,
                totalFound,
                isComplete: totalFound >= g.maxTotal,
                missingIndices
            });
        }
    });
    return multiGroups;
}

function renderRadarModal() {
    const groups = computeMultiPkgGroups();
    const partials = groups.filter(g => !g.isComplete);
    const completes = groups.filter(g => g.isComplete);

    document.getElementById('radar-stat-partial').textContent = partials.length;
    document.getElementById('radar-stat-complete').textContent = completes.length;

    const listEl = document.getElementById('radar-list');
    const ordered = [...partials, ...completes];
    listEl.innerHTML = ordered.length ? '' : '<div class="empty-msg">لا توجد شحنات متعددة الطرود حالياً في المخزن</div>';

    ordered.forEach(g => {
        const shelves = [...new Set(g.activeItems.map(s => s.shelf_id))];
        const card = document.createElement('div');
        card.className = `shipment-card ${g.isComplete ? 'search-match' : 'aging'}`;
        card.innerHTML = `
            <div class="shipment-top-row">
                <div class="shipment-code">${escHtml(g.tracking)}</div>
                <span class="${g.isComplete ? 'badge-success' : 'badge-warning'}">
                    ${g.isComplete ? `مكتملة (${g.totalFound}/${g.maxTotal})` : `ناقصة (${g.totalFound}/${g.maxTotal})`}
                </span>
            </div>
            <div class="shipment-client">${escHtml(g.clientName)} ${g.clientCode ? `(${escHtml(g.clientCode)})` : ''}</div>
            <div class="shipment-specs">
                <span class="spec-chip">بالمخزن: ${g.activeItems.length}</span>
                ${g.archivedItems.length ? `<span class="spec-chip">سُلّم مسبقاً: ${g.archivedItems.length}</span>` : ''}
                ${shelves.map(sh => `<button type="button" class="shelf-pill" data-jump-shelf="${sh}">${sh}</button>`).join('')}
            </div>
            ${!g.isComplete && g.missingIndices.length ? `<div class="shipment-meta" style="color:#b91c1c;font-weight:700;">الطرود التي لم تصل بعد: رقم ${g.missingIndices.join('، ')}</div>` : ''}
            <div class="shipment-actions">
                <button class="btn btn-primary" data-locate-trk="${escHtml(g.tracking)}">عرض كل الرفوف والمسار 3D</button>
                <button class="btn btn-whatsapp" data-wa-trk="${escHtml(g.tracking)}">واتساب للعميل</button>
            </div>
        `;
        listEl.appendChild(card);
    });
}

document.getElementById('open-radar-btn').addEventListener('click', () => {
    renderRadarModal();
    radarModal.classList.remove('hidden');
});
document.getElementById('close-radar-modal').addEventListener('click', () => radarModal.classList.add('hidden'));

document.getElementById('radar-list').addEventListener('click', (e) => {
    const shBtn = e.target.closest('button[data-jump-shelf]');
    if (shBtn) {
        radarModal.classList.add('hidden');
        focusOnShelf(shBtn.dataset.jumpShelf);
        openShelfDrawer(shBtn.dataset.jumpShelf);
        return;
    }
    const locBtn = e.target.closest('button[data-locate-trk]');
    if (locBtn) {
        radarModal.classList.add('hidden');
        searchInput.value = locBtn.dataset.locateTrk;
        searchInput.dispatchEvent(new Event('input'));
        return;
    }
    const waBtn = e.target.closest('button[data-wa-trk]');
    if (waBtn) {
        const items = shipments.filter(s => (s.tracking_number || '').toUpperCase() === waBtn.dataset.waTrk.toUpperCase());
        if (items.length) copyWhatsAppMessage(items, items[0].client_name, items[0].client_code);
    }
});

// ------------------------------------------
// 6. لوحة متابعة الطرود (متأخرة / راجع / غير معلوم)
// ------------------------------------------
const alertsModal = document.getElementById('alerts-modal');
let activeAlertTab = 'aging';

function getAlertSets() {
    const agingItems = shipments.filter(s => isAging(s.created_at));
    const returnedItems = shipments.filter(s => s.packaging_type === 'راجع' || (s.notes && s.notes.includes('راجع للمخزن')));
    const unknownItems = shipments.filter(s => (s.tracking_number || '').startsWith('UNKNOWN-') || (s.notes && s.notes.includes('غير معلوم')));
    const uniqueFlagged = new Set([...agingItems, ...returnedItems, ...unknownItems].map(x => x.id));
    return { agingItems, returnedItems, unknownItems, totalUnique: uniqueFlagged.size };
}

function renderAlertsModal() {
    const { agingItems, returnedItems, unknownItems } = getAlertSets();
    document.getElementById('atab-aging-c').textContent = agingItems.length;
    document.getElementById('atab-returned-c').textContent = returnedItems.length;
    document.getElementById('atab-unknown-c').textContent = unknownItems.length;

    const listEl = document.getElementById('alerts-list');
    const items = activeAlertTab === 'aging' ? agingItems : activeAlertTab === 'returned' ? returnedItems : unknownItems;
    listEl.innerHTML = items.length ? '' : '<div class="empty-msg">لا توجد طرود في هذا القسم حالياً</div>';

    items.forEach(item => {
        const card = document.createElement('div');
        card.className = 'shipment-card';
        card.innerHTML = `
            <div class="shipment-top-row">
                <div class="shipment-code">${escHtml(item.pkg_code || item.tracking_number)}</div>
                <span class="badge">طابق: ${escHtml(item.shelf_id)}</span>
                <span class="badge-warning">منذ: ${calcDaysInWarehouse(item.created_at)}</span>
            </div>
            <div class="shipment-client">${escHtml(item.client_name || 'بدون اسم')} ${item.client_code ? `(${escHtml(item.client_code)})` : ''}</div>
            <div class="shipment-specs">
                <span class="spec-chip">${Number(item.weight_kg || 0)} kg</span>
                <span class="spec-chip">${Number(item.cbm || 0)} CBM</span>
                <span class="spec-chip">${escHtml(item.packaging_type || 'كيس')}</span>
                ${item.photo_url ? `<button type="button" class="shipment-photo-btn" data-photo-id="${item.id}">📸 عرض الصورة</button>` : ''}
            </div>
            ${item.notes ? `<div class="shipment-meta">ملاحظة: ${escHtml(item.notes)}</div>` : ''}
            <div class="shipment-actions">
                <button class="btn btn-primary" data-alert-jump="${escHtml(item.shelf_id)}" data-alert-trk="${escHtml(item.pkg_code || item.tracking_number)}">فتح الطابق وتحديد الطرد</button>
            </div>
        `;
        listEl.appendChild(card);
    });
}

document.getElementById('open-alerts-btn').addEventListener('click', () => {
    renderAlertsModal();
    alertsModal.classList.remove('hidden');
});
document.getElementById('close-alerts-modal').addEventListener('click', () => alertsModal.classList.add('hidden'));

document.querySelectorAll('.alerts-tabs button[data-atab]').forEach(tab => {
    tab.addEventListener('click', () => {
        document.querySelectorAll('.alerts-tabs button[data-atab]').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        activeAlertTab = tab.dataset.atab;
        renderAlertsModal();
    });
});

document.getElementById('alerts-list').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-alert-jump]');
    if (!btn) return;
    alertsModal.classList.add('hidden');
    searchInput.value = btn.dataset.alertTrk;
    searchInput.dispatchEvent(new Event('input'));
    focusOnShelf(btn.dataset.alertJump);
    openShelfDrawer(btn.dataset.alertJump);
});

// ------------------------------------------
// 7. دليل العملاء الذكي (Clients Directory)
// ------------------------------------------
const clientsModal = document.getElementById('clients-modal');
const clientsSearchInput = document.getElementById('clients-search-input');
const clientsSortSelect = document.getElementById('clients-sort-select');

function renderClientsDirectory() {
    const map = new Map();
    shipments.forEach(s => {
        const key = (s.client_code || s.client_name || 'غير معلوم').trim().toUpperCase();
        if (!map.has(key)) {
            map.set(key, {
                name: s.client_name || 'عميل غير محدد',
                code: s.client_code || '',
                items: []
            });
        }
        const entry = map.get(key);
        if (!entry.name && s.client_name) entry.name = s.client_name;
        entry.items.push(s);
    });

    const q = clientsSearchInput.value.trim().toLowerCase();
    const sortBy = clientsSortSelect.value;

    let clientsArr = Array.from(map.values()).map(c => {
        const totals = calculateUniqueTotals(c.items);
        return {
            ...c,
            count: c.items.length,
            weight: totals.totalWeight,
            cbm: totals.totalCbm,
            shelves: [...new Set(c.items.map(x => x.shelf_id))]
        };
    });

    if (q) {
        clientsArr = clientsArr.filter(c =>
            c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q)
        );
    }

    clientsArr.sort((a, b) => sortBy === 'weight' ? b.weight - a.weight : sortBy === 'cbm' ? b.cbm - a.cbm : b.count - a.count);

    const listEl = document.getElementById('clients-list');
    listEl.innerHTML = clientsArr.length ? '' : '<div class="empty-msg">لا يوجد عملاء مطابقون</div>';

    clientsArr.forEach(c => {
        const card = document.createElement('div');
        card.className = 'client-dir-card';
        card.dataset.clientQuery = c.code || c.name;
        card.innerHTML = `
            <div class="shipment-top-row">
                <strong style="color:#1e40af;">${escHtml(c.name)}</strong>
                ${c.code ? `<span class="badge">${escHtml(c.code)}</span>` : ''}
            </div>
            <div class="shipment-specs">
                <span class="spec-chip">${c.count} طرد</span>
                <span class="spec-chip">${c.weight.toFixed(2)} kg</span>
                <span class="spec-chip">${c.cbm.toFixed(4)} CBM</span>
            </div>
            <div class="shipment-meta">الرفوف: ${c.shelves.join(' ، ')}</div>
        `;
        listEl.appendChild(card);
    });
}

document.getElementById('open-clients-btn').addEventListener('click', () => {
    renderClientsDirectory();
    clientsModal.classList.remove('hidden');
});
clientsSearchInput.addEventListener('input', renderClientsDirectory);
clientsSortSelect.addEventListener('change', renderClientsDirectory);
document.getElementById('close-clients-modal').addEventListener('click', () => clientsModal.classList.add('hidden'));

document.getElementById('clients-list').addEventListener('click', (e) => {
    const card = e.target.closest('.client-dir-card');
    if (!card) return;
    clientsModal.classList.add('hidden');
    searchInput.value = card.dataset.clientQuery;
    searchInput.dispatchEvent(new Event('input'));
});

// ------------------------------------------
// 8. لوحة أداء الموظفين (Staff Leaderboard — للأدمن فقط)
// ------------------------------------------
const leaderboardModal = document.getElementById('leaderboard-modal');
const leaderboardPeriodSelect = document.getElementById('leaderboard-period-select');

function renderLeaderboardModal() {
    const mode = leaderboardPeriodSelect.value;
    const filtered = auditLogs.filter(l => matchesDateFilter(l.created_at, mode, null, null));
    const stats = new Map();

    filtered.forEach(l => {
        const { actor } = extractActorInfo(l.details);
        if (!stats.has(actor)) {
            stats.set(actor, { actor, inCount: 0, deliverCount: 0, moveEditCount: 0, deleteCount: 0, total: 0 });
        }
        const st = stats.get(actor);
        st.total++;
        if (l.action_type === 'إدخال') st.inCount++;
        else if (l.action_type === 'تسليم') st.deliverCount++;
        else if (l.action_type === 'نقل' || l.action_type === 'تعديل') st.moveEditCount++;
        else if (l.action_type === 'حذف') st.deleteCount++;
    });

    const ranked = Array.from(stats.values()).sort((a, b) => b.total - a.total);
    const listEl = document.getElementById('leaderboard-list');
    listEl.innerHTML = ranked.length ? '' : '<div class="empty-msg">لا توجد بيانات إنجاز في هذه الفترة</div>';

    ranked.forEach((st, idx) => {
        const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : String(idx + 1);
        const card = document.createElement('div');
        card.className = 'leader-card';
        card.innerHTML = `
            <div style="display:flex;align-items:center;gap:12px;">
                <div class="leader-rank">${medal}</div>
                <div>
                    <strong style="font-size:1rem;">${escHtml(st.actor)}</strong>
                    <div class="shipment-specs" style="margin-top:4px;">
                        <span class="spec-chip">إدخال: ${st.inCount}</span>
                        <span class="spec-chip">تسليم: ${st.deliverCount}</span>
                        <span class="spec-chip">نقل/تعديل: ${st.moveEditCount}</span>
                        <span class="spec-chip">حذف: ${st.deleteCount}</span>
                    </div>
                </div>
            </div>
            <div style="text-align:center;">
                <div style="font-size:1.3rem;font-weight:800;color:#2563eb;">${st.total}</div>
                <small class="subtitle">حركة</small>
            </div>
        `;
        listEl.appendChild(card);
    });
}

document.getElementById('open-leaderboard-btn').addEventListener('click', () => {
    if (!currentUser?.is_admin) return;
    renderLeaderboardModal();
    leaderboardModal.classList.remove('hidden');
});
leaderboardPeriodSelect.addEventListener('change', renderLeaderboardModal);
document.getElementById('close-leaderboard-modal').addEventListener('click', () => leaderboardModal.classList.add('hidden'));

// ------------------------------------------
// 9. لوحة التحليلات والرسوم البيانية (Analytics Dashboard — للأدمن فقط)
// ------------------------------------------
const analyticsModal = document.getElementById('analytics-modal');
const analyticsCharts = {};

function renderAnalyticsCharts() {
    if (!window.Chart) {
        showToast('مكتبة Chart.js غير محمّلة — تحقق من الإنترنت', 'error');
        return;
    }

    const isDark = document.body.classList.contains('dark-mode');
    const txtColor = isDark ? '#e2e8f0' : '#334155';
    const gridColor = isDark ? 'rgba(148,163,184,0.18)' : 'rgba(148,163,184,0.25)';

    Object.values(analyticsCharts).forEach(ch => { if (ch) ch.destroy(); });

    // 1. حركة الإدخال والتسليم آخر 7 أيام
    const daysLabels = [];
    const dayKeys = [];
    const inSeries = [];
    const outSeries = [];
    for (let i = 6; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86400000);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        dayKeys.push(key);
        daysLabels.push(d.toLocaleDateString('ar-IQ', { weekday: 'short', day: 'numeric' }));
        inSeries.push(0);
        outSeries.push(0);
    }
    auditLogs.forEach(l => {
        if (!l.created_at) return;
        const d = new Date(l.created_at);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const idx = dayKeys.indexOf(key);
        if (idx === -1) return;
        if (l.action_type === 'إدخال') inSeries[idx]++;
        if (l.action_type === 'تسليم') outSeries[idx]++;
    });

    analyticsCharts.daily = new window.Chart(document.getElementById('chart-daily-flow'), {
        type: 'bar',
        data: {
            labels: daysLabels,
            datasets: [
                { label: 'إدخال', data: inSeries, backgroundColor: '#16a34a', borderRadius: 6 },
                { label: 'تسليم', data: outSeries, backgroundColor: '#2563eb', borderRadius: 6 }
            ]
        },
        options: {
            responsive: true,
            plugins: { legend: { labels: { color: txtColor } } },
            scales: {
                x: { ticks: { color: txtColor }, grid: { color: gridColor } },
                y: { beginAtZero: true, ticks: { color: txtColor, precision: 0 }, grid: { color: gridColor } }
            }
        }
    });

    // 2. نسبة الشحن الجوي مقابل البحري
    let air = 0, sea = 0, otherShip = 0;
    shipments.forEach(s => {
        const t = String(s.shipping_type || '').toLowerCase();
        if (t.includes('جوي') || t.includes('air')) air++;
        else if (t.includes('بحري') || t.includes('sea')) sea++;
        else otherShip++;
    });

    analyticsCharts.ship = new window.Chart(document.getElementById('chart-shipping-type'), {
        type: 'doughnut',
        data: {
            labels: ['شحن جوي', 'شحن بحري', 'أخرى / غير محدد'],
            datasets: [{ data: [air, sea, otherShip], backgroundColor: ['#06b6d4', '#1d4ed8', '#94a3b8'] }]
        },
        options: { responsive: true, plugins: { legend: { labels: { color: txtColor } } } }
    });

    // 3. إشغال الرفوف والغرف (A–M, Q)
    const rackNames = RACK_LAYOUT.map(r => r.name);
    const rackCounts = RACK_LAYOUT.map(r => shipments.filter(s => (s.shelf_id || '').startsWith(r.name)).length);
    const rackColors = RACK_LAYOUT.map(r => r.room === 'الغرفة الأولى' ? '#ea580c' : '#7c3aed');

    analyticsCharts.rooms = new window.Chart(document.getElementById('chart-rooms'), {
        type: 'bar',
        data: {
            labels: rackNames,
            datasets: [{ label: 'عدد الطرود', data: rackCounts, backgroundColor: rackColors, borderRadius: 6 }]
        },
        options: {
            responsive: true,
            plugins: { legend: { labels: { color: txtColor } } },
            scales: {
                x: { ticks: { color: txtColor }, grid: { color: gridColor } },
                y: { beginAtZero: true, ticks: { color: txtColor, precision: 0 }, grid: { color: gridColor } }
            }
        }
    });

    // 4. توزيع التغليف
    const packTypes = ['كيس', 'كرتون', 'طرد صغير', 'راجع'];
    const packCounts = packTypes.map(pt => shipments.filter(s => (s.packaging_type || 'كيس') === pt).length);

    analyticsCharts.pack = new window.Chart(document.getElementById('chart-packaging'), {
        type: 'pie',
        data: {
            labels: packTypes,
            datasets: [{ data: packCounts, backgroundColor: ['#16a34a', '#b45309', '#64748b', '#e11d48'] }]
        },
        options: { responsive: true, plugins: { legend: { labels: { color: txtColor } } } }
    });
}

document.getElementById('open-analytics-btn').addEventListener('click', () => {
    if (!currentUser?.is_admin) return;
    analyticsModal.classList.remove('hidden');
    setTimeout(renderAnalyticsCharts, 60);
});
document.getElementById('close-analytics-modal').addEventListener('click', () => analyticsModal.classList.add('hidden'));

// ------------------------------------------
// 10. النسخ الاحتياطي والاستعادة (JSON + Excel شامل 3 أوراق + PDF احترافي — للأدمن فقط)
// ------------------------------------------
const backupModal = document.getElementById('backup-modal');

document.getElementById('open-backup-btn').addEventListener('click', () => {
    if (!currentUser?.is_admin) return;
    backupModal.classList.remove('hidden');
});
document.getElementById('close-backup-modal').addEventListener('click', () => backupModal.classList.add('hidden'));

function downloadBlobFile(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

// أ) نسخة احتياطية JSON
document.getElementById('backup-json-btn').addEventListener('click', () => {
    const payload = {
        app: 'المخزن الذكي 3D — الوسام إكسبريس',
        version: '2.0',
        exported_at: new Date().toISOString(),
        exported_by: currentUser?.display_name || 'Admin',
        counts: { active: shipments.length, archive: archive.length, audit_logs: auditLogs.length },
        shipments_all: [...shipments, ...archive],
        audit_logs: auditLogs
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    downloadBlobFile(blob, `نسخة_احتياطية_المخزن_${new Date().toISOString().slice(0, 10)}.json`);
    showToast('تم تحميل النسخة الاحتياطية (JSON) بنجاح', 'success');
});

// ب) استعادة قاعدة البيانات من ملف JSON
document.getElementById('restore-json-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
        const text = await file.text();
        const data = JSON.parse(text);
        const rows = Array.isArray(data.shipments_all) ? data.shipments_all : [];
        if (!rows.length) {
            showToast('الملف لا يحتوي على بيانات شحنات صالحة', 'error');
            e.target.value = '';
            return;
        }
        const ok = await openCustomDialog({
            title: 'تأكيد استعادة النسخة الاحتياطية',
            message: `تم العثور على ${rows.length} شحنة في الملف. سيتم إضافة الشحنات غير الموجودة حالياً بدون مسح أي سجل حالي. متابعة؟`,
            type: 'warning',
            confirmText: 'نعم، استعادة',
            cancelText: 'إلغاء'
        });
        if (!ok) { e.target.value = ''; return; }

        const existingCodes = new Set([...shipments, ...archive].map(s => (s.pkg_code || '').toUpperCase()));
        const toInsert = rows
            .filter(r => r.pkg_code && !existingCodes.has(String(r.pkg_code).toUpperCase()))
            .map(({ id, ...rest }) => rest);

        if (!toInsert.length) {
            showToast('جميع الشحنات في الملف موجودة مسبقاً في قاعدة البيانات', 'warning');
            e.target.value = '';
            return;
        }

        const chunkSize = 50;
        let restored = 0;
        for (let i = 0; i < toInsert.length; i += chunkSize) {
            const chunk = toInsert.slice(i, i + chunkSize);
            const { error } = await supabaseClient.from('shipments').insert(chunk);
            if (!error) restored += chunk.length;
        }

        await logAudit('استرجاع', { details: `استعادة نسخة احتياطية JSON (${restored} شحنة جديدة)` });
        await fetchAllData();
        showToast(`تمت استعادة ${restored} شحنة بنجاح!`, 'success');
    } catch (err) {
        showToast(`خطأ في قراءة الملف: ${err.message}`, 'error');
    }
    e.target.value = '';
});

// ج) Excel شامل احترافي (3 أوراق عمل في ملف واحد)
function addStyledExcelSheet(wb, { sheetName, title, subtitle, columns, rows, summaryRow = null }) {
    const ws = wb.addWorksheet(sheetName, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 4 }] });
    ws.columns = columns.map(c => ({ key: c.key, width: c.width || 18 }));

    ws.mergeCells(1, 1, 1, columns.length);
    const tCell = ws.getCell(1, 1);
    tCell.value = title;
    tCell.font = { name: 'Tahoma', size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
    tCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
    tCell.alignment = { vertical: 'middle', horizontal: 'center' };
    ws.getRow(1).height = 32;

    ws.mergeCells(2, 1, 2, columns.length);
    const sCell = ws.getCell(2, 1);
    sCell.value = subtitle;
    sCell.font = { name: 'Tahoma', size: 10, italic: true, color: { argb: 'FF1E40AF' } };
    sCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };
    sCell.alignment = { vertical: 'middle', horizontal: 'center' };
    ws.getRow(2).height = 22;

    const hr = ws.getRow(4);
    hr.height = 26;
    columns.forEach((col, i) => {
        const cell = hr.getCell(i + 1);
        cell.value = col.header;
        cell.font = { name: 'Tahoma', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        cell.border = { top: { style: 'thin' }, bottom: { style: 'medium' }, left: { style: 'thin' }, right: { style: 'thin' } };
    });
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: columns.length } };

    rows.forEach((rowData, idx) => {
        const r = ws.addRow(rowData);
        r.height = 22;
        r.eachCell({ includeEmpty: true }, (cell) => {
            cell.font = { name: 'Tahoma', size: 9.5, color: { argb: 'FF0F172A' } };
            cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
            if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
            cell.border = {
                top: { style: 'thin', color: { argb: 'FFE2E8F0' } }, bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                left: { style: 'thin', color: { argb: 'FFE2E8F0' } }, right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
            };
        });
    });

    if (summaryRow) {
        const sr = ws.addRow(summaryRow);
        sr.height = 26;
        sr.eachCell({ includeEmpty: true }, (cell) => {
            cell.font = { name: 'Tahoma', size: 10, bold: true, color: { argb: 'FF065F46' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCFCE7' } };
            cell.alignment = { vertical: 'middle', horizontal: 'center' };
            cell.border = { top: { style: 'medium', color: { argb: 'FF16A34A' } }, bottom: { style: 'medium', color: { argb: 'FF16A34A' } } };
        });
    }
}

document.getElementById('backup-excel-btn').addEventListener('click', async () => {
    if (!window.ExcelJS) { showToast('مكتبة ExcelJS غير محمّلة', 'error'); return; }
    const wb = new window.ExcelJS.Workbook();
    wb.creator = 'المخزن الذكي 3D — الوسام إكسبريس';

    const actTot = calculateUniqueTotals(shipments);
    addStyledExcelSheet(wb, {
        sheetName: 'جرد المخزن',
        title: 'جرد المخزن الحالي — الوسام إكسبريس',
        subtitle: `تاريخ التقرير: ${formatDate(new Date().toISOString())} | الطرود: ${shipments.length} | الوزن: ${actTot.totalWeight.toFixed(2)} kg | الحجم: ${actTot.totalCbm.toFixed(4)} CBM`,
        columns: [
            { header: 'الطابق', key: 'shelf', width: 10 }, { header: 'رقم التتبع', key: 'trk', width: 25 },
            { header: 'رمز الطرد', key: 'pkg', width: 27 }, { header: 'كود العميل', key: 'cc', width: 13 },
            { header: 'اسم العميل', key: 'cn', width: 22 }, { header: 'الوزن (kg)', key: 'w', width: 12 },
            { header: 'الحجم (CBM)', key: 'c', width: 13 }, { header: 'التسلسل', key: 'sq', width: 10 },
            { header: 'التغليف', key: 'pk', width: 11 }, { header: 'الشحن', key: 'sh', width: 13 },
            { header: 'مدة البقاء', key: 'ag', width: 13 }, { header: 'تاريخ الإدخال', key: 'dt', width: 20 },
            { header: 'ملاحظات', key: 'nt', width: 28 }
        ],
        rows: shipments.map(s => ({
            shelf: s.shelf_id, trk: s.tracking_number, pkg: s.pkg_code, cc: s.client_code || '-',
            cn: s.client_name || '-', w: Number(s.weight_kg || 0), c: Number(s.cbm || 0),
            sq: s.pkg_sequence || '1/1', pk: s.packaging_type || 'كيس', sh: s.shipping_type || '-',
            ag: calcDaysInWarehouse(s.created_at), dt: formatDate(s.created_at), nt: s.notes || ''
        })),
        summaryRow: { shelf: 'الإجمالي', trk: `${shipments.length} طرد`, w: Number(actTot.totalWeight.toFixed(2)), c: Number(actTot.totalCbm.toFixed(4)) }
    });

    const arcTot = calculateUniqueTotals(archive);
    addStyledExcelSheet(wb, {
        sheetName: 'أرشيف المُسلّمة',
        title: 'أرشيف الشحنات المُسلّمة — الوسام إكسبريس',
        subtitle: `إجمالي المُسلّمة: ${archive.length} طرد | الوزن: ${arcTot.totalWeight.toFixed(2)} kg | الحجم: ${arcTot.totalCbm.toFixed(4)} CBM`,
        columns: [
            { header: 'الطابق', key: 'shelf', width: 10 }, { header: 'سُلّمت بواسطة', key: 'act', width: 18 },
            { header: 'رقم التتبع', key: 'trk', width: 25 }, { header: 'رمز الطرد', key: 'pkg', width: 27 },
            { header: 'اسم العميل', key: 'cn', width: 22 }, { header: 'الوزن', key: 'w', width: 12 },
            { header: 'الحجم', key: 'c', width: 13 }, { header: 'تاريخ التسليم', key: 'dt', width: 20 }
        ],
        rows: archive.map(a => ({
            shelf: a.shelf_id, act: getDeliveredByActor(a) || '-', trk: a.tracking_number, pkg: a.pkg_code,
            cn: a.client_name || '-', w: Number(a.weight_kg || 0), c: Number(a.cbm || 0), dt: formatDate(a.delivered_at)
        })),
        summaryRow: { shelf: 'الإجمالي', trk: `${archive.length} طرد`, w: Number(arcTot.totalWeight.toFixed(2)), c: Number(arcTot.totalCbm.toFixed(4)) }
    });

    addStyledExcelSheet(wb, {
        sheetName: 'سجل الحركات',
        title: 'سجل الحركات الشامل — الوسام إكسبريس',
        subtitle: `إجمالي الحركات المسجّلة: ${auditLogs.length}`,
        columns: [
            { header: 'الحركة', key: 'act', width: 12 }, { header: 'الموظف', key: 'actor', width: 18 },
            { header: 'رمز الطرد', key: 'pkg', width: 26 }, { header: 'العميل', key: 'cn', width: 20 },
            { header: 'من', key: 'fr', width: 10 }, { header: 'إلى', key: 'to', width: 10 },
            { header: 'التفاصيل', key: 'det', width: 38 }, { header: 'التاريخ', key: 'dt', width: 20 }
        ],
        rows: auditLogs.map(l => {
            const { actor, cleanDetails } = extractActorInfo(l.details);
            return {
                act: l.action_type, actor, pkg: l.pkg_code || l.tracking_number || '-',
                cn: l.client_name || '-', fr: l.from_shelf || '-', to: l.to_shelf || '-',
                det: cleanDetails || '-', dt: formatDate(l.created_at)
            };
        })
    });

    const buffer = await wb.xlsx.writeBuffer();
    downloadBlobFile(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `النسخة_الشاملة_للمخزن_${new Date().toISOString().slice(0, 10)}.xlsx`);
    showToast('تم تصدير النسخة الشاملة (Excel - 3 أوراق) بنجاح', 'success');
});

// د) تقرير PDF احترافي ومنسّق بالعربية (طباعة/حفظ كـ PDF بدون تقطع الحروف)
document.getElementById('backup-pdf-btn').addEventListener('click', () => {
    const win = window.open('', '_blank');
    if (!win) {
        showToast('المتصفح حجب نافذة التقرير — اسمح بالنوافذ المنبثقة (Pop-ups) لهذا الموقع', 'error');
        return;
    }

    const actTot = calculateUniqueTotals(shipments);
    const arcTot = calculateUniqueTotals(archive);
    const rowsHtml = shipments.map((s, idx) => `
        <tr style="background:${idx % 2 === 1 ? '#f8fafc' : '#fff'}">
            <td>${idx + 1}</td>
            <td><strong>${escHtml(s.shelf_id)}</strong></td>
            <td dir="ltr">${escHtml(s.pkg_code || s.tracking_number)}</td>
            <td>${escHtml(s.client_name || '-')} ${s.client_code ? `<small>(${escHtml(s.client_code)})</small>` : ''}</td>
            <td>${Number(s.weight_kg || 0).toFixed(2)}</td>
            <td>${Number(s.cbm || 0).toFixed(4)}</td>
            <td>${escHtml(s.pkg_sequence || '1/1')}</td>
            <td>${escHtml(s.packaging_type || 'كيس')}</td>
            <td>${escHtml(s.shipping_type || '-')}</td>
            <td>${escHtml(formatDate(s.created_at))}</td>
        </tr>
    `).join('');

    const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<title>تقرير المخزن الشامل — الوسام إكسبريس</title>
<style>
    @page { size: A4 landscape; margin: 12mm; }
    body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #0f172a; margin: 0; padding: 16px; }
    .header { background: linear-gradient(135deg, #1e3a8a, #2563eb); color: #fff; padding: 18px 24px; border-radius: 12px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
    .header h1 { margin: 0 0 4px; font-size: 20px; }
    .header p { margin: 0; font-size: 12px; opacity: 0.9; }
    .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 18px; }
    .kpi { background: #f8fafc; border: 1px solid #cbd5e1; border-right: 4px solid #2563eb; border-radius: 10px; padding: 10px 14px; }
    .kpi span { font-size: 11px; color: #64748b; display: block; }
    .kpi strong { font-size: 16px; color: #0f172a; }
    h2 { font-size: 14px; color: #1e3a8a; border-bottom: 2px solid #e2e8f0; padding-bottom: 6px; margin: 14px 0 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; }
    th { background: #1e40af; color: #fff; padding: 7px 6px; text-align: center; border: 1px solid #1e3a8a; }
    td { padding: 6px; text-align: center; border: 1px solid #e2e8f0; word-break: break-word; }
    .footer { margin-top: 16px; font-size: 10px; color: #64748b; text-align: center; border-top: 1px solid #e2e8f0; padding-top: 8px; }
    @media print { .no-print { display: none; } }
</style>
</head>
<body>
    <div class="header">
        <div>
            <h1>تقرير المخزن الذكي — الوسام إكسبريس</h1>
            <p>نسخة رسمية شاملة لجرد المخزن والأرشيف — صُدرت بواسطة: ${escHtml(currentUser?.display_name || 'المدير')}</p>
        </div>
        <div style="text-align:left;font-size:12px;">
            <div>التاريخ: ${escHtml(formatDate(new Date().toISOString()))}</div>
        </div>
    </div>
    <div class="kpis">
        <div class="kpi"><span>إجمالي طرود المخزن</span><strong>${shipments.length} طرد</strong></div>
        <div class="kpi"><span>الوزن والحجم الحالي</span><strong>${actTot.totalWeight.toFixed(2)} kg | ${actTot.totalCbm.toFixed(4)} CBM</strong></div>
        <div class="kpi"><span>الطرود المُسلّمة (الأرشيف)</span><strong>${archive.length} طرد</strong></div>
        <div class="kpi"><span>وزن المُسلّم / سجل الحركات</span><strong>${arcTot.totalWeight.toFixed(2)} kg | ${auditLogs.length} حركة</strong></div>
    </div>
    <h2>تفاصيل الشحنات الموجودة حالياً في المخزن</h2>
    <table>
        <thead>
            <tr>
                <th>#</th><th>الطابق</th><th>رمز الطرد / التتبع</th><th>العميل</th>
                <th>الوزن (kg)</th><th>الحجم (CBM)</th><th>التسلسل</th><th>التغليف</th><th>نوع الشحن</th><th>تاريخ الإدخال</th>
            </tr>
        </thead>
        <tbody>${rowsHtml || '<tr><td colspan="10">المخزن فارغ</td></tr>'}</tbody>
    </table>
    <div class="footer">تم توليد هذا التقرير آلياً من نظام المخزن الذكي 3D — الوسام إكسبريس</div>
    <script>setTimeout(() => window.print(), 450);<\/script>
</body>
</html>`;

    win.document.open();
    win.document.write(html);
    win.document.close();
});

// ------------------------------------------
// 11. ربط عدادات الرادار والتنبيهات + صلاحيات الأدمن تلقائياً
// ------------------------------------------
const _origSyncCargoPro = syncCargo3D;
syncCargo3D = function() {
    _origSyncCargoPro();

    // تحديث شارة رادار الشحنات الناقصة
    const radarBadge = document.getElementById('radar-count-badge');
    if (radarBadge) {
        const partialCount = computeMultiPkgGroups().filter(g => !g.isComplete).length;
        radarBadge.textContent = partialCount;
        radarBadge.classList.toggle('hidden', partialCount === 0);
    }

    // تحديث شارة المتأخرة / الراجعة / غير المعلومة
    const alertsBadge = document.getElementById('alerts-count-badge');
    if (alertsBadge) {
        const { totalUnique } = getAlertSets();
        alertsBadge.textContent = totalUnique;
        alertsBadge.classList.toggle('hidden', totalUnique === 0);
    }

    // تحديث النوافذ المفتوحة لحظياً عند أي تغيير
    if (!radarModal.classList.contains('hidden')) renderRadarModal();
    if (!alertsModal.classList.contains('hidden')) renderAlertsModal();
    if (!clientsModal.classList.contains('hidden')) renderClientsDirectory();
    if (!leaderboardModal.classList.contains('hidden')) renderLeaderboardModal();
};

const _origApplyPermsPro = applyPermissionsUI;
applyPermissionsUI = function() {
    _origApplyPermsPro();
    const isAdmin = Boolean(currentUser && currentUser.is_admin);
    ['open-leaderboard-btn', 'open-analytics-btn', 'open-backup-btn'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('hidden', !isAdmin);
    });
    const deliverAiBtn = document.getElementById('open-ai-deliver-btn');
    if (deliverAiBtn) deliverAiBtn.classList.toggle('hidden', !hasPerm('deliver'));

    const bDel = document.getElementById('bulk-deliver-btn');
    if (bDel) bDel.classList.toggle('hidden', !hasPerm('deliver'));
    const bMov = document.getElementById('bulk-move-btn');
    if (bMov) bMov.classList.toggle('hidden', !hasPerm('move'));
};

// إغلاق النوافذ الجديدة عند النقر على الخلفية
[aiDeliverModal, radarModal, alertsModal, clientsModal, leaderboardModal, analyticsModal, backupModal, photoViewerModal]
    .filter(Boolean)
    .forEach(m => m.addEventListener('click', (e) => { if (e.target === m) m.classList.add('hidden'); }));

// ==========================================
// 15. نظام الدقة الكاملة (Forensic Audit + Details Modal + Full Action Logging)
// ==========================================
const FIELD_LABELS = {
    tracking_number: 'رقم التتبع الرئيسي',
    pkg_code: 'رمز الطرد الفريد (PKG)',
    shelf_id: 'الطابق',
    client_name: 'اسم العميل',
    client_code: 'كود العميل',
    weight_kg: 'الوزن (kg)',
    cbm: 'الحجم (CBM)',
    pkg_sequence: 'تسلسل الطرد',
    pkg_index: 'رقم الطرد',
    pkg_total: 'إجمالي الطرود',
    packaging_type: 'نوع التغليف',
    shipping_type: 'نوع الشحن',
    goods_type: 'نوع البضاعة',
    shipment_date: 'تاريخ الستيكر',
    status: 'الحالة',
    notes: 'الملاحظات',
    delivered_at: 'تاريخ التسليم',
    has_photo: 'مرفق صورة للحالة'
};

let auditSchemaHasMeta = true;
const pendingForensicMap = new Map(); // pkgCode/tracking -> { source, before, after, extra, ts }
let currentActiveSource = null;
let currentFilteredAuditLogs = [];
let lastForensicPlainReport = '';

function genOpId() {
    return `OP-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

function formatDateExact(iso) {
    if (!iso) return '-';
    return new Date(iso).toLocaleString('ar-IQ', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
}

function calcExactStay(startIso, endIso = null) {
    if (!startIso) return '-';
    const diffMs = Math.max(0, (endIso ? new Date(endIso).getTime() : Date.now()) - new Date(startIso).getTime());
    const days = Math.floor(diffMs / 86400000);
    const hours = Math.floor((diffMs % 86400000) / 3600000);
    const mins = Math.floor((diffMs % 3600000) / 60000);
    if (days > 0) return `${days} يوم و ${hours} ساعة و ${mins} دقيقة`;
    if (hours > 0) return `${hours} ساعة و ${mins} دقيقة`;
    return `${mins} دقيقة`;
}

function detectDeviceSummary() {
    const ua = navigator.userAgent || '';
    const isMob = /Android|iPhone|iPad|Mobile/i.test(ua);
    let browser = 'متصفح';
    if (ua.includes('Edg/')) browser = 'Edge';
    else if (ua.includes('Chrome/')) browser = 'Chrome';
    else if (ua.includes('Firefox/')) browser = 'Firefox';
    else if (ua.includes('Safari/')) browser = 'Safari';
    return `${isMob ? 'موبايل' : 'حاسبة'} (${browser})`;
}

// تنظيف اللقطة واستبعاد Base64 الضخم للصورة مع الاحتفاظ بحالة وجودها
function sanitizeShipmentSnapshot(item) {
    if (!item || typeof item !== 'object') return null;
    return {
        id: item.id || '',
        tracking_number: String(item.tracking_number || ''),
        pkg_code: String(item.pkg_code || ''),
        shelf_id: String(item.shelf_id || ''),
        client_name: String(item.client_name || ''),
        client_code: String(item.client_code || ''),
        weight_kg: Number(item.weight_kg || 0),
        cbm: Number(item.cbm || 0),
        pkg_sequence: String(item.pkg_sequence || '1/1'),
        pkg_index: Number(item.pkg_index || 1),
        pkg_total: Number(item.pkg_total || 1),
        packaging_type: String(item.packaging_type || 'كيس'),
        shipping_type: String(item.shipping_type || ''),
        goods_type: String(item.goods_type || ''),
        shipment_date: String(item.shipment_date || ''),
        status: String(item.status || ''),
        notes: String(item.notes || ''),
        created_at: item.created_at || '',
        delivered_at: item.delivered_at || '',
        has_photo: Boolean(item.photo_url || item.has_photo)
    };
}

function computeFieldDiff(before, after) {
    if (!before || !after) return [];
    const diffs = [];
    Object.keys(FIELD_LABELS).forEach(key => {
        const oldVal = before[key] ?? '';
        const newVal = after[key] ?? '';
        if (String(oldVal).trim() !== String(newVal).trim()) {
            diffs.push({ field: key, label: FIELD_LABELS[key], from: oldVal, to: newVal });
        }
    });
    return diffs;
}

function setPendingForensic(codeOrTrk, ctx) {
    const key = String(codeOrTrk || '').trim().toUpperCase();
    if (!key) return;
    // تنظيف أي سجلات قديمة لم تُنفّذ (مثل عند الضغط على إلغاء)
    const now = Date.now();
    pendingForensicMap.forEach((v, k) => { if (now - v.ts > 120000) pendingForensicMap.delete(k); });
    pendingForensicMap.set(key, { ...ctx, ts: now });
}

function consumePendingForensic(pkgCode, trackingNumber) {
    const k1 = String(pkgCode || '').trim().toUpperCase();
    const k2 = String(trackingNumber || '').trim().toUpperCase();
    if (k1 && pendingForensicMap.has(k1)) {
        const v = pendingForensicMap.get(k1);
        pendingForensicMap.delete(k1);
        return v;
    }
    if (k2 && pendingForensicMap.has(k2)) {
        const v = pendingForensicMap.get(k2);
        pendingForensicMap.delete(k2);
        return v;
    }
    return null;
}

// استخراج جميع البيانات الوصفية لأي حركة (سواء من عمود metadata أو مدمجة في details)
function extractAuditMeta(log) {
    const rawText = String(log?.details || '');
    let meta = {};
    let cleanText = rawText;

    if (log && log.metadata && typeof log.metadata === 'object' && Object.keys(log.metadata).length) {
        meta = { ...log.metadata };
    }

    const metaMarkerIdx = rawText.indexOf('[META]:');
    if (metaMarkerIdx !== -1) {
        const jsonPart = rawText.slice(metaMarkerIdx + 7).trim();
        cleanText = rawText.slice(0, metaMarkerIdx).trim();
        if (!Object.keys(meta).length) {
            try { meta = JSON.parse(jsonPart); } catch (_) {}
        }
    }

    const actorMatch = cleanText.match(/—\s*بواسطة:\s*(.+)$/);
    const actor = log?.actor_name || meta.actor_name || (actorMatch ? actorMatch[1].trim() : 'النظام');
    const cleanDetails = actorMatch ? cleanText.replace(/—\s*بواسطة:\s*.+$/, '').trim() : cleanText;

    return {
        opId: meta.op_id || (log?.id ? `LOG-${String(log.id).slice(0, 8).toUpperCase()}` : '-'),
        actor,
        actorUsername: log?.actor_username || meta.actor_username || '',
        actorRole: meta.actor_role || '',
        source: log?.source_channel || meta.source || 'النظام',
        device: meta.device || '',
        iso: meta.iso || log?.created_at || '',
        before: meta.before || null,
        after: meta.after || null,
        diff: Array.isArray(meta.diff) ? meta.diff : [],
        snapshot: meta.snapshot || null,
        extra: meta.extra || null,
        cleanDetails
    };
}

// تحديث دالة extractActorInfo الأصلية لتقرأ كل الصيغ الجديدة والقديمة بسلاسة
extractActorInfo = function(details) {
    const raw = String(details || '');
    const cut = raw.indexOf('[META]:');
    const text = cut !== -1 ? raw.slice(0, cut).trim() : raw;
    const match = text.match(/—\s*بواسطة:\s*(.+)$/);
    if (match) {
        return { actor: match[1].trim(), cleanDetails: text.replace(/—\s*بواسطة:\s*.+$/, '').trim() };
    }
    return { actor: 'النظام', cleanDetails: text };
};

// ترقية دالة logAudit لحفظ الدقة الكاملة مع fallback تلقائي وآمن
async function insertAuditRowSafe(payload, compactMeta) {
    if (auditSchemaHasMeta) {
        const { error } = await supabaseClient.from('audit_logs').insert([{
            ...payload,
            actor_name: compactMeta.actor_name,
            actor_username: compactMeta.actor_username,
            source_channel: compactMeta.source,
            metadata: compactMeta
        }]);
        if (!error) return;
        const msg = String(error.message || '');
        if (error.code === 'PGRST204' || error.code === '42703' || msg.includes('column') || msg.includes('metadata')) {
            auditSchemaHasMeta = false;
        } else {
            console.error('Audit insert error:', error);
            return;
        }
    }
    const metaTag = ` [META]:${JSON.stringify(compactMeta)}`;
    await supabaseClient.from('audit_logs').insert([{
        ...payload,
        details: `${payload.details}${metaTag}`
    }]);
}

logAudit = async function(actionType, data = {}) {
    try {
        const actor = currentUser ? currentUser.display_name : 'النظام';
        const actorUsername = currentUser ? currentUser.username : '';
        const actorRole = currentUser ? (currentUser.is_admin ? 'مدير' : 'موظف') : 'نظام';

        const pending = consumePendingForensic(data.pkg_code, data.tracking_number);
        const rawLiveMatch = data.pkg_code
            ? (shipments.find(s => (s.pkg_code || '').toUpperCase() === String(data.pkg_code).toUpperCase())
                || archive.find(a => (a.pkg_code || '').toUpperCase() === String(data.pkg_code).toUpperCase()))
            : null;

        const beforeSnap = data.before || pending?.before || (['نقل', 'تسليم', 'حذف', 'استرجاع'].includes(actionType) ? sanitizeShipmentSnapshot(rawLiveMatch) : null);
        const afterSnap = data.after || pending?.after || (actionType === 'حذف' ? null : sanitizeShipmentSnapshot(rawLiveMatch));
        let diffList = Array.isArray(data.diff) ? data.diff : (pending?.diff || []);
        if (!diffList.length && beforeSnap && afterSnap) {
            diffList = computeFieldDiff(beforeSnap, afterSnap);
        }

        const source = data.source || pending?.source || currentActiveSource || 'واجهة النظام';
        const baseDetails = data.details || '';
        const finalDetails = baseDetails.includes('بواسطة:') ? baseDetails : `${baseDetails} — بواسطة: ${actor}`;

        const compactMeta = {
            op_id: genOpId(),
            iso: new Date().toISOString(),
            actor_name: actor,
            actor_username: actorUsername,
            actor_role: actorRole,
            source,
            device: detectDeviceSummary(),
            before: beforeSnap,
            after: afterSnap,
            diff: diffList,
            snapshot: sanitizeShipmentSnapshot(data.snapshot || afterSnap || beforeSnap || rawLiveMatch),
            extra: data.extra || pending?.extra || null
        };

        await insertAuditRowSafe({
            action_type: actionType,
            tracking_number: data.tracking_number || compactMeta.snapshot?.tracking_number || '',
            pkg_code: data.pkg_code || compactMeta.snapshot?.pkg_code || '',
            client_code: data.client_code || compactMeta.snapshot?.client_code || '',
            client_name: data.client_name || compactMeta.snapshot?.client_name || '',
            from_shelf: data.from_shelf || '',
            to_shelf: data.to_shelf || '',
            details: finalDetails
        }, compactMeta);

        if (typeof liveSyncChannel !== 'undefined' && liveSyncChannel) {
            liveSyncChannel.send({
                type: 'broadcast',
                event: 'warehouse_action',
                payload: {
                    actor, actorUsername, actionType,
                    pkgCode: data.pkg_code || data.tracking_number || '',
                    toShelf: data.to_shelf || data.from_shelf || ''
                }
            });
        }
    } catch (err) {
        console.error('Forensic logAudit error:', err);
    }
};

// ------------------------------------------
// ربط التقاط اللقطات (قبل ← بعد) وجميع العمليات الحساسة
// ------------------------------------------

// 1) الإضافة اليدوية
const _fManual = document.getElementById('manual-add-form');
if (_fManual) {
    _fManual.addEventListener('submit', () => {
        const trk = document.getElementById('m-tracking').value.trim().toUpperCase();
        const seqStr = document.getElementById('m-seq').value.trim() || '1/1';
        const seq = parseSequence(seqStr);
        const pkg = buildUniquePkgCode(trk, document.getElementById('m-pkg-code').value.trim(), seq);
        setPendingForensic(pkg, {
            source: 'إدخال يدوي',
            after: {
                tracking_number: trk, pkg_code: pkg, shelf_id: currentShelfId,
                client_code: document.getElementById('m-client-code').value.trim(),
                client_name: document.getElementById('m-client-name').value.trim(),
                weight_kg: parseFloat(document.getElementById('m-weight').value) || 0,
                cbm: parseFloat(document.getElementById('m-cbm').value) || 0,
                pkg_sequence: seqStr, pkg_index: seq.index, pkg_total: seq.total,
                packaging_type: document.getElementById('m-packaging').value,
                shipping_type: document.getElementById('m-shipping-type').value.trim(),
                goods_type: document.getElementById('m-goods-type').value.trim(),
                notes: document.getElementById('m-notes').value.trim(),
                status: 'in_warehouse', has_photo: Boolean(pendingManualPhoto)
            }
        });
    }, true);
}

// 2) تعديل الشحنة (مع مقارنة حقل بحقل)
let _activeEditBefore = null;
const _origOpenEditForensic = openEditShipmentModal;
openEditShipmentModal = function(item) {
    _activeEditBefore = sanitizeShipmentSnapshot(item);
    _origOpenEditForensic(item);
};

const _fEdit = document.getElementById('edit-shipment-form');
if (_fEdit) {
    _fEdit.addEventListener('submit', () => {
        const trk = document.getElementById('edit-tracking').value.trim().toUpperCase();
        const pkg = document.getElementById('edit-pkg-code').value.trim().toUpperCase();
        const seqStr = document.getElementById('edit-seq').value.trim() || '1/1';
        const seq = parseSequence(seqStr);
        const afterSnap = {
            ...(_activeEditBefore || {}),
            tracking_number: trk,
            pkg_code: pkg,
            shelf_id: document.getElementById('edit-shelf').value,
            pkg_sequence: seqStr, pkg_index: seq.index, pkg_total: seq.total,
            client_code: document.getElementById('edit-client-code').value.trim(),
            client_name: document.getElementById('edit-client-name').value.trim(),
            weight_kg: parseFloat(document.getElementById('edit-weight').value) || 0,
            cbm: parseFloat(document.getElementById('edit-cbm').value) || 0,
            packaging_type: document.getElementById('edit-packaging').value,
            shipping_type: document.getElementById('edit-shipping-type').value.trim(),
            goods_type: document.getElementById('edit-goods-type').value.trim(),
            notes: document.getElementById('edit-notes').value.trim(),
            has_photo: Boolean(pendingEditPhoto || _activeEditBefore?.has_photo)
        };
        const diff = computeFieldDiff(_activeEditBefore, afterSnap);
        setPendingForensic(pkg, {
            source: 'تعديل يدوي',
            before: _activeEditBefore,
            after: afterSnap,
            diff
        });
    }, true);
}

// 3) أزرار الدرج (نقل / تسليم / حذف)
shelfShipmentsList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const item = shipments.find(s => s.id === btn.dataset.id);
    if (!item) return;
    const act = btn.dataset.action;
    if (act === 'move' || act === 'deliver' || act === 'delete') {
        const before = sanitizeShipmentSnapshot(item);
        const srcMap = { move: 'نقل فردي من الطابق', deliver: 'تسليم يدوي من الطابق', delete: 'حذف يدوي من الطابق' };
        setPendingForensic(item.pkg_code || item.tracking_number, {
            source: srcMap[act],
            before,
            after: act === 'deliver' ? { ...before, status: 'delivered', delivered_at: new Date().toISOString() } : null
        });
    }
}, true);

// 4) استرجاع من الأرشيف
archiveList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-restore]');
    if (!btn) return;
    const item = archive.find(a => a.id === btn.dataset.restore);
    if (!item) return;
    const before = sanitizeShipmentSnapshot(item);
    setPendingForensic(item.pkg_code || item.tracking_number, {
        source: 'استرجاع من الأرشيف',
        before,
        after: { ...before, status: 'in_warehouse', delivered_at: '' }
    });
}, true);

// 5) قائمة الفاشلة (تسجيل الحذف والمصدر عند الإدخال)
failedList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-faction]');
    if (!btn) return;
    const { faction, fid } = btn.dataset;
    const item = failedQueue.find(f => f.id === fid);
    if (!item) return;

    if (faction === 'remove') {
        logAudit('حذف من الفاشلة', {
            tracking_number: item.partial?.tracking_number || '',
            pkg_code: item.partial?.pkg_code || '',
            client_name: item.partial?.client_name || '',
            to_shelf: item.shelfId || '',
            source: 'قائمة الشحنات الفاشلة',
            details: `تم حذف صورة فاشلة (${item.fileName}) — سبب الفشل السابق: ${item.reason}`,
            extra: { fileName: item.fileName, shelfId: item.shelfId, reason: item.reason, partial: item.partial || {} }
        });
    } else if (faction === 'save' || faction === 'unknown' || faction === 'returned' || faction === 'retry') {
        const card = btn.closest('.failed-card');
        const trk = card?.querySelector('.f-tracking')?.value.trim().toUpperCase() || item.partial?.tracking_number || '';
        const srcNames = {
            save: 'إدخال يدوي من قائمة الفاشلة',
            unknown: 'حفظ كطرد غير معلوم',
            returned: 'تسجيل راجع للمخزن',
            retry: 'إعادة فحص بالوضع العميق'
        };
        currentActiveSource = srcNames[faction];
        if (trk) setPendingForensic(trk, { source: srcNames[faction], extra: { fileName: item.fileName, prevReason: item.reason } });
        setTimeout(() => { currentActiveSource = null; }, 5000);
    }
}, true);

// 6) مسح AI (إدخال + تسليم)
document.getElementById('ai-image-input')?.addEventListener('change', () => {
    currentActiveSource = 'مسح ستيكر (AI + QR)';
    setTimeout(() => { currentActiveSource = null; }, 60000);
}, true);

document.getElementById('ai-deliver-input')?.addEventListener('change', () => {
    currentActiveSource = 'تسليم ذكي بالستيكر (AI + QR)';
    setTimeout(() => { currentActiveSource = null; }, 60000);
}, true);

// 7) العمليات الجماعية بدقة كاملة (استبدال المستمعات لإرسال لقطة كاملة لكل طرد)
function replaceBtnAndBind(id, handler) {
    const oldEl = document.getElementById(id);
    if (!oldEl) return;
    const fresh = oldEl.cloneNode(true);
    oldEl.replaceWith(fresh);
    fresh.addEventListener('click', handler);
}

replaceBtnAndBind('bulk-deliver-btn', async () => {
    if (!hasPerm('deliver')) { showToast('ليس لديك صلاحية التسليم', 'error'); return; }
    const selected = shipments.filter(s => bulkSelectedIds.has(s.id));
    if (!selected.length) { showToast('حدد طرداً واحداً على الأقل أولاً', 'warning'); return; }

    const ok = await openCustomDialog({
        title: 'تسليم جماعي للطرود المحددة',
        message: `هل تريد تسليم ${selected.length} طرد دفعة واحدة ونقلها إلى الأرشيف؟`,
        type: 'success', confirmText: `نعم، تسليم (${selected.length})`, cancelText: 'إلغاء'
    });
    if (!ok) return;

    const ids = selected.map(s => s.id);
    const nowIso = new Date().toISOString();
    const { error } = await supabaseClient.from('shipments').update({ status: 'delivered', delivered_at: nowIso }).in('id', ids);
    if (error) { showToast(`خطأ في التسليم الجماعي: ${error.message}`, 'error'); return; }

    for (const item of selected) {
        const before = sanitizeShipmentSnapshot(item);
        const after = { ...before, status: 'delivered', delivered_at: nowIso };
        await logAudit('تسليم', {
            tracking_number: item.tracking_number, pkg_code: item.pkg_code,
            client_code: item.client_code, client_name: item.client_name,
            from_shelf: item.shelf_id, source: `تسليم جماعي (${selected.length} طرد)`,
            before, after, diff: computeFieldDiff(before, after),
            details: `تسليم جماعي ضمن دفعة من ${selected.length} طرود من طابق ${item.shelf_id}`
        });
    }
    bulkSelectedIds.clear();
    showToast(`تم تسليم ${selected.length} طرد وتسجيل كل واحد بدقة كاملة!`, 'success');
    await fetchAllData();
});

replaceBtnAndBind('bulk-move-btn', async () => {
    if (!hasPerm('move')) { showToast('ليس لديك صلاحية النقل', 'error'); return; }
    const selected = shipments.filter(s => bulkSelectedIds.has(s.id));
    if (!selected.length) { showToast('حدد طرداً واحداً على الأقل أولاً', 'warning'); return; }

    const shelfOptions = ALL_SHELVES.map(sh => ({ value: sh, label: `${sh} — ${shelfRegistry.get(sh)?.room || ''}` }));
    const target = await openCustomDialog({
        title: `نقل جماعي (${selected.length} طرد)`,
        message: 'اختر الطابق الجديد لنقل جميع الطرود المحددة إليه:',
        type: 'warning', mode: 'select', defaultValue: currentShelfId, options: shelfOptions,
        confirmText: 'نقل الكل الآن', cancelText: 'إلغاء'
    });
    if (!target || target === currentShelfId) return;

    const ids = selected.map(s => s.id);
    const { error } = await supabaseClient.from('shipments').update({ shelf_id: target }).in('id', ids);
    if (error) { showToast(`خطأ في النقل الجماعي: ${error.message}`, 'error'); return; }

    for (const item of selected) {
        const before = sanitizeShipmentSnapshot(item);
        const after = { ...before, shelf_id: target };
        await logAudit('نقل', {
            tracking_number: item.tracking_number, pkg_code: item.pkg_code,
            client_code: item.client_code, client_name: item.client_name,
            from_shelf: item.shelf_id, to_shelf: target, source: `نقل جماعي (${selected.length} طرد)`,
            before, after, diff: computeFieldDiff(before, after),
            details: `نقل جماعي من ${item.shelf_id} إلى ${target}`
        });
    }
    bulkSelectedIds.clear();
    showToast(`تم نقل ${selected.length} طرد إلى ${target} وتسجيل كل حركة بدقة!`, 'success');
    await fetchAllData();
});

// 8) تسجيل عمليات النظام الأخرى (موظفين / إعدادات / شخصية / تصدير / دخول)
usersAdminList.addEventListener('change', (e) => {
    const cb = e.target.closest('input[type="checkbox"][data-pkey]');
    if (!cb) return;
    const user = allUsersList.find(u => u.id === cb.dataset.uid);
    const permObj = PERM_LABELS.find(p => p.key === cb.dataset.pkey);
    if (user) {
        logAudit('إدارة موظفين', {
            source: 'لوحة المدير',
            details: `${cb.checked ? 'منح' : 'سحب'} صلاحية "${permObj?.label || cb.dataset.pkey}" للموظف ${user.display_name} (@${user.username})`,
            extra: { target_user: user.username, permission: cb.dataset.pkey, new_value: cb.checked }
        });
    }
});

usersAdminList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-uact]');
    if (!btn) return;
    const user = allUsersList.find(u => u.id === btn.dataset.uid);
    if (!user) return;
    if (btn.dataset.uact === 'toggle-approve') {
        logAudit('إدارة موظفين', {
            source: 'لوحة المدير',
            details: `${!user.is_approved ? 'تفعيل وموافقة على' : 'إيقاف'} حساب الموظف ${user.display_name} (@${user.username})`,
            extra: { target_user: user.username, approved_after: !user.is_approved }
        });
    } else if (btn.dataset.uact === 'delete-user') {
        logAudit('إدارة موظفين', {
            source: 'لوحة المدير',
            details: `بدء إجراء حذف حساب الموظف ${user.display_name} (@${user.username})`,
            extra: { target_user: user.username }
        });
    }
}, true);

document.getElementById('save-settings-btn')?.addEventListener('click', () => {
    const oldDays = agingDays;
    const newDays = parseInt(document.getElementById('aging-days-input').value, 10) || 15;
    const newKeySet = Boolean(document.getElementById('api-key-input').value.trim());
    logAudit('إعدادات', {
        source: 'نافذة الإعدادات',
        details: `تحديث إعدادات النظام (أيام التأخر: ${oldDays} ← ${newDays} | مفتاح AI: ${newKeySet ? 'مضبوط/محدّث' : 'فارغ'})`,
        extra: { aging_days_from: oldDays, aging_days_to: newDays, api_key_present: newKeySet }
    });
}, true);

document.getElementById('save-avatar-btn')?.addEventListener('click', () => {
    logAudit('شخصية', {
        source: 'استوديو الشخصية',
        details: `تحديث مظهر الشخصية (${document.getElementById('av-gender').value === 'female' ? 'بنت' : 'ولد'} | ${document.getElementById('av-hair-style').value} | إكسسوار: ${document.getElementById('av-accessory').value})`
    });
}, true);

[
    { id: 'export-excel-btn', label: 'تصدير جرد المخزن Excel' },
    { id: 'export-audit-btn', label: 'تصدير سجل الحركات Excel' },
    { id: 'export-archive-btn', label: 'تصدير أرشيف المُسلّمة Excel' },
    { id: 'backup-json-btn', label: 'تحميل نسخة احتياطية JSON' },
    { id: 'backup-excel-btn', label: 'تحميل نسخة شاملة Excel (3 أوراق)' },
    { id: 'backup-pdf-btn', label: 'إنشاء تقرير PDF شامل' }
].forEach(({ id, label }) => {
    document.getElementById(id)?.addEventListener('click', () => {
        logAudit('تصدير / نسخ', { source: 'التقارير والنسخ الاحتياطي', details: label });
    });
});

const _origCompleteLoginF = completeLogin;
completeLogin = async function(user) {
    await _origCompleteLoginF(user);
    if (!sessionStorage.getItem('wh_login_logged_' + user.username)) {
        sessionStorage.setItem('wh_login_logged_' + user.username, '1');
        logAudit('دخول / خروج', {
            source: 'بوابة الدخول',
            details: `تسجيل دخول ${user.display_name} (@${user.username}) إلى النظام`
        });
    }
};

// ------------------------------------------
// نافذة التفاصيل الدقيقة والخط الزمني (Forensic Details Modal)
// ------------------------------------------
const forensicModal = document.getElementById('forensic-modal');
const forensicBody = document.getElementById('forensic-body');
const forensicTitle = document.getElementById('forensic-title');
const forensicSubtitle = document.getElementById('forensic-subtitle');

function buildKV(label, val, isLtr = false) {
    return `<div class="forensic-kv"><span>${escHtml(label)}</span><strong${isLtr ? ' dir="ltr"' : ''}>${escHtml(val === '' || val === null || val === undefined ? '-' : val)}</strong></div>`;
}

function buildDiffTableHtml(diffList) {
    if (!diffList || !diffList.length) return '';
    return `
        <table class="diff-table">
            <thead>
                <tr><th>الحقل المتغيّر</th><th>القيمة السابقة (قبل)</th><th>القيمة الجديدة (بعد)</th></tr>
            </thead>
            <tbody>
                ${diffList.map(d => `
                    <tr class="diff-changed">
                        <td><strong>${escHtml(d.label || FIELD_LABELS[d.field] || d.field)}</strong></td>
                        <td class="diff-old">${escHtml(d.from === '' || d.from === null || d.from === undefined ? '(فارغ)' : String(d.from))}</td>
                        <td class="diff-new">${escHtml(d.to === '' || d.to === null || d.to === undefined ? '(فارغ)' : String(d.to))}</td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
    `;
}

function openShipmentForensic(shipId) {
    const item = shipments.find(s => s.id === shipId) || archive.find(a => a.id === shipId);
    if (!item) { showToast('تعذر العثور على بيانات الشحنة', 'error'); return; }

    const isArchived = item.status === 'delivered';
    const room = shelfRegistry.get(item.shelf_id)?.room || '-';
    const trk = String(item.tracking_number || '').toUpperCase();
    const pkg = String(item.pkg_code || '').toUpperCase();
    const siblings = trk ? [...shipments, ...archive].filter(x => (x.tracking_number || '').toUpperCase() === trk) : [item];
    const ratio = (Number(item.cbm) > 0 && Number(item.weight_kg) > 0) ? `${(Number(item.weight_kg) / Number(item.cbm)).toFixed(1)} kg/m³` : '-';

    const historyLogs = auditLogs.filter(l =>
        (pkg && String(l.pkg_code || '').toUpperCase() === pkg) ||
        (trk && String(l.tracking_number || '').toUpperCase() === trk && !String(l.pkg_code || '').toUpperCase().includes('PKG-'))
    );

    forensicTitle.textContent = `🔍 الملف التفصيلي الكامل: ${item.pkg_code || item.tracking_number}`;
    forensicSubtitle.textContent = `${item.client_name || 'بدون اسم'} | الحالة: ${isArchived ? 'مُسلّمة (في الأرشيف)' : `داخل المخزن (طابق ${item.shelf_id})`}`;

    let reportLines = [
        `=== تقرير الشحنة الدقيق — الوسام إكسبريس ===`,
        `رمز الطرد: ${item.pkg_code || '-'}`,
        `رقم التتبع: ${item.tracking_number || '-'}`,
        `العميل: ${item.client_name || '-'} (${item.client_code || '-'})`,
        `الحالة: ${isArchived ? 'مُسلّم' : 'بالمخزن'} | الطابق: ${item.shelf_id || '-'} (${room})`,
        `الوزن: ${Number(item.weight_kg || 0)} kg | الحجم: ${Number(item.cbm || 0)} CBM | التسلسل: ${item.pkg_sequence || '1/1'}`,
        `التغليف: ${item.packaging_type || 'كيس'} | الشحن: ${item.shipping_type || '-'} | البضاعة: ${item.goods_type || '-'}`,
        `تاريخ الإدخال: ${formatDateExact(item.created_at)}`,
        `تاريخ التسليم: ${isArchived ? formatDateExact(item.delivered_at) : 'لم يُسلّم بعد'}`,
        `مدة البقاء: ${calcExactStay(item.created_at, item.delivered_at)}`,
        `الملاحظات: ${item.notes || '-'}`
    ];

    const timelineHtml = !hasPerm('view_audit')
        ? `<div class="empty-msg">عرض الخط الزمني الكامل يتطلب صلاحية «عرض سجل الحركات».</div>`
        : historyLogs.length
            ? `<div class="forensic-timeline">${historyLogs.map(log => {
                const m = extractAuditMeta(log);
                reportLines.push(`• [${formatDateExact(log.created_at)}] ${log.action_type} — ${m.actor} (${m.source}): ${m.cleanDetails}`);
                return `
                    <div class="timeline-entry">
                        <div class="timeline-top">
                            <div>
                                <span class="audit-tag tag-${log.action_type}">${escHtml(log.action_type)}</span>
                                <span class="badge-actor">👤 ${escHtml(m.actor)}${m.actorUsername ? ` (@${escHtml(m.actorUsername)})` : ''}</span>
                                <span class="badge-source">${escHtml(m.source)}</span>
                                <span class="badge-opid">${escHtml(m.opId)}</span>
                            </div>
                            <small class="audit-time">${formatDateExact(log.created_at)}</small>
                        </div>
                        <div class="shipment-meta">${escHtml(m.cleanDetails || '-')}</div>
                        ${m.diff.length ? buildDiffTableHtml(m.diff) : ''}
                    </div>
                `;
            }).join('')}</div>`
            : `<div class="empty-msg">لا توجد حركات مسجّلة لهذا الطرد في السجل الحالي.</div>`;

    const siblingsHtml = siblings.length > 1
        ? `<div class="forensic-section">
            <div class="forensic-section-title"><span>📦 الطرود الشقيقة لنفس رقم التتبع (${siblings.length} طرد)</span></div>
            <div class="audit-meta-chips">${siblings.map(sb => `
                <span class="spec-chip">${escHtml(sb.pkg_code)} | ${escHtml(sb.pkg_sequence || '-')} | ${sb.status === 'delivered' ? 'مُسلّم' : `طابق ${escHtml(sb.shelf_id)}`} | ${Number(sb.weight_kg || 0)} kg</span>
            `).join('')}</div>
           </div>` : '';

    const photoHtml = item.photo_url
        ? `<div class="forensic-section">
            <div class="forensic-section-title"><span>📸 صورة حالة الطرد الموثّقة</span></div>
            <img src="${item.photo_url}" alt="صورة الطرد" style="max-height:240px;border-radius:10px;object-fit:contain;cursor:pointer;" onclick="this.requestFullscreen && this.requestFullscreen()">
           </div>` : '';

    lastForensicPlainReport = reportLines.join('\n');

    forensicBody.innerHTML = `
        <div class="forensic-section">
            <div class="forensic-section-title"><span>1. جميع البيانات التفصيلية للشحنة</span><span class="badge-opid">${escHtml(item.id)}</span></div>
            <div class="forensic-kv-grid">
                ${buildKV('رقم التتبع الرئيسي', item.tracking_number, true)}
                ${buildKV('رمز الطرد الفريد (PKG)', item.pkg_code, true)}
                ${buildKV('اسم العميل', item.client_name)}
                ${buildKV('كود العميل', item.client_code, true)}
                ${buildKV('الطابق الحالي / السابق', item.shelf_id)}
                ${buildKV('الغرفة / القسم', room)}
                ${buildKV('الحالة الحالية', isArchived ? 'مُسلّمة (الأرشيف)' : 'موجودة في المخزن')}
                ${buildKV('الوزن (kg)', `${Number(item.weight_kg || 0).toFixed(3)} kg`)}
                ${buildKV('الحجم (CBM)', `${Number(item.cbm || 0).toFixed(4)} CBM`)}
                ${buildKV('الكثافة التقديرية', ratio, true)}
                ${buildKV('تسلسل الطرد', item.pkg_sequence || '1/1')}
                ${buildKV('نوع التغليف', item.packaging_type || 'كيس')}
                ${buildKV('نوع الشحن', item.shipping_type)}
                ${buildKV('نوع البضاعة', item.goods_type)}
                ${buildKV('تاريخ الستيكر الأصلي', item.shipment_date)}
                ${buildKV('مرفق صورة؟', item.photo_url ? 'نعم (موجودة بالأسفل)' : 'لا')}
                ${buildKV('وقت الإدخال الدقيق', formatDateExact(item.created_at))}
                ${buildKV('وقت التسليم الدقيق', isArchived ? formatDateExact(item.delivered_at) : 'لم يُسلّم')}
                ${buildKV('مدة البقاء الدقيقة', calcExactStay(item.created_at, item.delivered_at))}
                ${buildKV('الملاحظات الكاملة', item.notes)}
            </div>
        </div>
        ${photoHtml}
        ${siblingsHtml}
        <div class="forensic-section">
            <div class="forensic-section-title"><span>2. الخط الزمني الكامل لجميع حركات هذا الطرد (${historyLogs.length})</span></div>
            ${timelineHtml}
        </div>
    `;

    forensicModal.classList.remove('hidden');
}

function openAuditLogForensic(log) {
    if (!log) return;
    const m = extractAuditMeta(log);
    const snap = m.snapshot || m.after || m.before || null;

    forensicTitle.textContent = `🔍 تفاصيل الحركة: ${log.action_type} — ${m.opId}`;
    forensicSubtitle.textContent = `نفّذت بواسطة: ${m.actor} | الوقت الدقيق: ${formatDateExact(log.created_at)}`;

    const linkedShip = (log.pkg_code || log.tracking_number)
        ? (shipments.find(s => (s.pkg_code || '').toUpperCase() === String(log.pkg_code || '').toUpperCase())
            || archive.find(a => (a.pkg_code || '').toUpperCase() === String(log.pkg_code || '').toUpperCase()))
        : null;

    lastForensicPlainReport = [
        `=== تقرير حركة مفصّل — الوسام إكسبريس ===`,
        `رقم العملية: ${m.opId}`,
        `نوع الحركة: ${log.action_type}`,
        `الموظف: ${m.actor}${m.actorUsername ? ` (@${m.actorUsername})` : ''} (${m.actorRole || '-'})`,
        `المصدر: ${m.source} | الجهاز: ${m.device || '-'}`,
        `الوقت: ${formatDateExact(log.created_at)} (${m.iso})`,
        `الرمز / التتبع: ${log.pkg_code || '-'} / ${log.tracking_number || '-'}`,
        `العميل: ${log.client_name || '-'} (${log.client_code || '-'})`,
        `من طابق: ${log.from_shelf || '-'} ← إلى طابق: ${log.to_shelf || '-'}`,
        `التفاصيل: ${m.cleanDetails || '-'}`,
        ...(m.diff.length ? ['--- التغييرات ---', ...m.diff.map(d => `* ${d.label}: "${d.from}" ← "${d.to}"`)] : [])
    ].join('\n');

    forensicBody.innerHTML = `
        <div class="forensic-section">
            <div class="forensic-section-title">
                <span>1. بطاقة التدقيق الرسمية للعملية</span>
                ${linkedShip ? `<button type="button" class="btn-forensic" data-forensic-ship="${linkedShip.id}">📦 فتح الملف الكامل للشحنة</button>` : ''}
            </div>
            <div class="forensic-kv-grid">
                ${buildKV('رقم العملية الفريد', m.opId, true)}
                ${buildKV('نوع العملية', log.action_type)}
                ${buildKV('اسم الموظف', m.actor)}
                ${buildKV('حساب الموظف', m.actorUsername ? `@${m.actorUsername}` : '-', true)}
                ${buildKV('الصلاحية / الدور', m.actorRole || '-')}
                ${buildKV('مصدر / قناة العملية', m.source)}
                ${buildKV('الجهاز والمتصفح', m.device)}
                ${buildKV('الوقت المحلي (بالثانية)', formatDateExact(log.created_at))}
                ${buildKV('الوقت العالمي ISO', m.iso, true)}
                ${buildKV('من طابق', log.from_shelf)}
                ${buildKV('إلى طابق', log.to_shelf)}
                ${buildKV('الوصف الكامل', m.cleanDetails)}
            </div>
        </div>
        ${m.diff.length ? `
            <div class="forensic-section">
                <div class="forensic-section-title"><span>2. التغييرات الدقيقة (قبل التعديل ← بعد التعديل)</span></div>
                ${buildDiffTableHtml(m.diff)}
            </div>
        ` : ''}
        ${snap ? `
            <div class="forensic-section">
                <div class="forensic-section-title"><span>3. لقطة كاملة لبيانات الشحنة وقت هذه الحركة</span></div>
                <div class="forensic-kv-grid">
                    ${Object.entries(FIELD_LABELS).filter(([k]) => snap[k] !== undefined && snap[k] !== '').map(([k, lbl]) => buildKV(lbl, k === 'has_photo' ? (snap[k] ? 'نعم' : 'لا') : snap[k], ['tracking_number', 'pkg_code', 'client_code'].includes(k))).join('')}
                </div>
            </div>
        ` : ''}
        ${m.extra ? `
            <div class="forensic-section">
                <div class="forensic-section-title"><span>4. بيانات إضافية للعملية</span></div>
                <pre dir="ltr" style="margin:0;font-size:0.78rem;overflow-x:auto;background:#0f172a;color:#e2e8f0;padding:10px;border-radius:10px;">${escHtml(JSON.stringify(m.extra, null, 2))}</pre>
            </div>
        ` : ''}
    `;

    forensicModal.classList.remove('hidden');
}

document.getElementById('close-forensic-modal').addEventListener('click', () => forensicModal.classList.add('hidden'));
forensicModal.addEventListener('click', (e) => { if (e.target === forensicModal) forensicModal.classList.add('hidden'); });

document.getElementById('forensic-copy-btn').addEventListener('click', () => {
    if (!lastForensicPlainReport) return;
    navigator.clipboard.writeText(lastForensicPlainReport).then(() => showToast('تم نسخ التقرير التفصيلي الكامل!', 'success'));
});

document.getElementById('forensic-print-btn').addEventListener('click', () => {
    const win = window.open('', '_blank');
    if (!win) { showToast('اسمح بالنوافذ المنبثقة للطباعة', 'error'); return; }
    win.document.open();
    win.document.write(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>${escHtml(forensicTitle.textContent)}</title>
    <style>body{font-family:'Segoe UI',Tahoma,sans-serif;padding:20px;color:#0f172a}
    .forensic-section{border:1px solid #cbd5e1;border-radius:10px;padding:12px;margin-bottom:14px}
    .forensic-section-title{font-weight:bold;color:#1e3a8a;border-bottom:1px solid #e2e8f0;padding-bottom:6px;margin-bottom:10px}
    .forensic-kv-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
    .forensic-kv{background:#f8fafc;border:1px solid #e2e8f0;padding:6px 8px;border-radius:6px;font-size:12px}
    .forensic-kv span{display:block;font-size:10px;color:#64748b}
    .diff-table{width:100%;border-collapse:collapse;font-size:11px}
    .diff-table th,.diff-table td{border:1px solid #cbd5e1;padding:6px;text-align:center}
    .timeline-entry{border:1px solid #e2e8f0;padding:8px;border-radius:8px;margin-bottom:6px;font-size:11px}
    button{display:none!important}</style></head><body><h2>${escHtml(forensicTitle.textContent)}</h2><p>${escHtml(forensicSubtitle.textContent)}</p>${forensicBody.innerHTML}<script>setTimeout(()=>window.print(),400);<\/script></body></html>`);
    win.document.close();
});

// مستمع موحّد لأزرار «التفاصيل الدقيقة» في كل مكان بالبرنامج
document.addEventListener('click', (e) => {
    const sBtn = e.target.closest('button[data-forensic-ship]');
    if (sBtn) { openShipmentForensic(sBtn.dataset.forensicShip); return; }
    const lBtn = e.target.closest('button[data-forensic-log]');
    if (lBtn) {
        const log = currentFilteredAuditLogs[Number(lBtn.dataset.forensicLog)];
        if (log) openAuditLogForensic(log);
    }
});

// ------------------------------------------
// تحديث عرض الدرج والأرشيف والمتابعة وسجل الحركات لإضافة زر «التفاصيل الدقيقة» + فلتر الموظف
// ------------------------------------------
const _prevRenderDrawer = renderDrawerList;
renderDrawerList = function() {
    _prevRenderDrawer();
    shelfShipmentsList.querySelectorAll('.shipment-card').forEach(card => {
        const editBtn = card.querySelector('button[data-id]');
        const topRow = card.querySelector('.shipment-top-row');
        if (editBtn && topRow && !card.querySelector('[data-forensic-ship]')) {
            const fBtn = document.createElement('button');
            fBtn.type = 'button';
            fBtn.className = 'btn-forensic';
            fBtn.dataset.forensicShip = editBtn.dataset.id;
            fBtn.textContent = '🔍 التفاصيل الدقيقة';
            topRow.appendChild(fBtn);
        }
    });
};

const _prevRenderArchive = renderArchiveList;
renderArchiveList = function() {
    _prevRenderArchive();
    archiveList.querySelectorAll('.shipment-card').forEach(card => {
        const rBtn = card.querySelector('button[data-restore]');
        const topRow = card.querySelector('.shipment-top-row');
        if (rBtn && topRow && !card.querySelector('[data-forensic-ship]')) {
            const fBtn = document.createElement('button');
            fBtn.type = 'button';
            fBtn.className = 'btn-forensic';
            fBtn.dataset.forensicShip = rBtn.dataset.restore;
            fBtn.textContent = '🔍 التفاصيل الدقيقة';
            topRow.appendChild(fBtn);
        }
    });
};

const _prevRenderAlerts = renderAlertsModal;
renderAlertsModal = function() {
    _prevRenderAlerts();
    const listEl = document.getElementById('alerts-list');
    const sets = getAlertSets();
    const items = activeAlertTab === 'aging' ? sets.agingItems : activeAlertTab === 'returned' ? sets.returnedItems : sets.unknownItems;
    listEl.querySelectorAll('.shipment-card').forEach((card, i) => {
        const item = items[i];
        const topRow = card.querySelector('.shipment-top-row');
        if (item && topRow && !card.querySelector('[data-forensic-ship]')) {
            const fBtn = document.createElement('button');
            fBtn.type = 'button';
            fBtn.className = 'btn-forensic';
            fBtn.dataset.forensicShip = item.id;
            fBtn.textContent = '🔍 التفاصيل الدقيقة';
            topRow.appendChild(fBtn);
        }
    });
};

const auditActorFilter = document.getElementById('audit-actor-filter');

function populateAuditActorDropdown() {
    if (!auditActorFilter) return;
    const prev = auditActorFilter.value;
    const actors = new Set();
    auditLogs.forEach(l => actors.add(extractAuditMeta(l).actor));
    auditActorFilter.innerHTML = '<option value="">كل الموظفين</option>';
    [...actors].sort().forEach(a => {
        const o = document.createElement('option');
        o.value = a; o.textContent = a;
        if (a === prev) o.selected = true;
        auditActorFilter.appendChild(o);
    });
}

auditActorFilter?.addEventListener('change', () => renderAuditList());

getFilteredAuditLogs = function() {
    const q = auditSearchInput.value.trim().toLowerCase();
    const act = auditActionFilter.value;
    const actorSel = auditActorFilter?.value || '';
    const dMode = auditDateFilter.value;
    const dFrom = auditDateFrom.value;
    const dTo = auditDateTo.value;

    return auditLogs.filter(l => {
        const m = extractAuditMeta(l);
        if (act && l.action_type !== act) return false;
        if (actorSel && m.actor !== actorSel) return false;
        if (!matchesDateFilter(l.created_at, dMode, dFrom, dTo)) return false;
        if (!q) return true;
        const haystack = [
            l.action_type, l.tracking_number, l.pkg_code, l.client_name, l.client_code,
            l.from_shelf, l.to_shelf, l.details, m.opId, m.actor, m.actorUsername, m.source
        ].join(' ').toLowerCase();
        return haystack.includes(q);
    });
};

renderAuditList = function() {
    populateAuditActorDropdown();
    const filtered = getFilteredAuditLogs();
    currentFilteredAuditLogs = filtered;

    document.getElementById('audit-stat-total').textContent = filtered.length;
    document.getElementById('audit-stat-in').textContent = filtered.filter(l => l.action_type === 'إدخال').length;
    document.getElementById('audit-stat-del').textContent = filtered.filter(l => l.action_type === 'تسليم').length;
    document.getElementById('audit-stat-mod').textContent = filtered.filter(l => l.action_type === 'نقل' || l.action_type === 'تعديل').length;
    const failEl = document.getElementById('audit-stat-fail');
    if (failEl) failEl.textContent = filtered.filter(l => l.action_type === 'حذف' || l.action_type === 'حذف من الفاشلة' || l.action_type === 'فشل فحص').length;

    auditList.innerHTML = filtered.length ? '' : '<div class="empty-msg">لا توجد حركات مطابقة</div>';
    filtered.forEach((log, idx) => {
        const m = extractAuditMeta(log);
        const diffPreview = m.diff.length
            ? `<div class="mini-diff-list">${m.diff.slice(0, 5).map(d => `<span class="mini-diff-chip">${escHtml(d.label)}: ${escHtml(String(d.from || 'فارغ'))} ← ${escHtml(String(d.to || 'فارغ'))}</span>`).join('')}${m.diff.length > 5 ? `<span class="mini-diff-chip">+${m.diff.length - 5} تغيير آخر</span>` : ''}</div>`
            : '';

        const el = document.createElement('div');
        el.className = 'audit-item';
        el.innerHTML = `
            <div class="audit-info">
                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:5px;">
                    <span class="audit-tag tag-${log.action_type}">${escHtml(log.action_type)}</span>
                    <span class="badge-actor">👤 ${escHtml(m.actor)}</span>
                    <span class="badge-source">${escHtml(m.source)}</span>
                    <span class="badge-opid">${escHtml(m.opId)}</span>
                    <strong>${escHtml(log.pkg_code || log.tracking_number || '-')}</strong>
                    ${log.client_name ? ` — <span style="color:#1e40af;font-weight:600">${escHtml(log.client_name)}</span>` : ''}
                    ${log.client_code ? `<small style="color:#64748b">(${escHtml(log.client_code)})</small>` : ''}
                </div>
                <div class="audit-meta-chips">
                    ${log.tracking_number && log.tracking_number !== log.pkg_code ? `<span class="spec-chip">تتبع: ${escHtml(log.tracking_number)}</span>` : ''}
                    ${log.from_shelf ? `<span class="spec-chip">من: ${escHtml(log.from_shelf)}</span>` : ''}
                    ${log.to_shelf ? `<span class="spec-chip">إلى: ${escHtml(log.to_shelf)}</span>` : ''}
                    ${m.snapshot?.weight_kg ? `<span class="spec-chip">${Number(m.snapshot.weight_kg)} kg</span>` : ''}
                    ${m.snapshot?.cbm ? `<span class="spec-chip">${Number(m.snapshot.cbm)} CBM</span>` : ''}
                    ${m.snapshot?.pkg_sequence ? `<span class="spec-chip">طرد ${escHtml(m.snapshot.pkg_sequence)}</span>` : ''}
                </div>
                ${diffPreview}
                <div class="shipment-meta">${escHtml(m.cleanDetails || '-')}</div>
            </div>
            <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;">
                <div class="audit-time">${formatDateExact(log.created_at)}</div>
                <button type="button" class="btn-forensic" data-forensic-log="${idx}">🔍 التفاصيل الدقيقة</button>
            </div>
        `;
        auditList.appendChild(el);
    });
};

// ترقية تصدير سجل الحركات إلى Excel بـ 20 عموداً تفصيلياً
replaceBtnAndBind('export-audit-btn', async () => {
    const filtered = getFilteredAuditLogs();
    logAudit('تصدير / نسخ', { source: 'سجل الحركات', details: `تصدير سجل الحركات Excel (${filtered.length} حركة)` });
    await exportProfessionalExcel({
        filename: `سجل_الحركات_الدقيق_${new Date().toISOString().slice(0, 10)}.xlsx`,
        sheetName: 'سجل الحركات التفصيلي',
        title: 'سجل الحركات الشامل عالي الدقة (Forensic Audit Log) — الوسام إكسبريس',
        subtitle: `تاريخ التصدير: ${formatDateExact(new Date().toISOString())} | عدد الحركات: ${filtered.length}`,
        columns: [
            { header: 'رقم العملية', key: 'opId', width: 22 },
            { header: 'نوع الحركة', key: 'act', width: 14 },
            { header: 'الموظف', key: 'actor', width: 18 },
            { header: 'حساب الموظف', key: 'uname', width: 14 },
            { header: 'الدور', key: 'role', width: 10 },
            { header: 'المصدر / القناة', key: 'src', width: 20 },
            { header: 'رقم التتبع', key: 'tracking', width: 25 },
            { header: 'رمز الطرد', key: 'pkg', width: 27 },
            { header: 'كود العميل', key: 'ccode', width: 13 },
            { header: 'اسم العميل', key: 'cname', width: 22 },
            { header: 'من طابق', key: 'from', width: 10 },
            { header: 'إلى طابق', key: 'to', width: 10 },
            { header: 'الوزن (kg)', key: 'wt', width: 12 },
            { header: 'الحجم (CBM)', key: 'cbm', width: 12 },
            { header: 'التسلسل', key: 'seq', width: 10 },
            { header: 'التغليف', key: 'pack', width: 11 },
            { header: 'نوع الشحن', key: 'ship', width: 12 },
            { header: 'الفروقات (قبل ← بعد)', key: 'diff', width: 38 },
            { header: 'التفاصيل الكاملة', key: 'details', width: 36 },
            { header: 'الوقت الدقيق (بالثانية)', key: 'date', width: 24 }
        ],
        rows: filtered.map(l => {
            const m = extractAuditMeta(l);
            const s = m.snapshot || {};
            const diffText = m.diff.map(d => `${d.label}: (${d.from || 'فارغ'} ← ${d.to || 'فارغ'})`).join(' | ');
            return {
                opId: m.opId, act: l.action_type, actor: m.actor, uname: m.actorUsername || '-',
                role: m.actorRole || '-', src: m.source, tracking: l.tracking_number || '-',
                pkg: l.pkg_code || '-', ccode: l.client_code || '-', cname: l.client_name || '-',
                from: l.from_shelf || '-', to: l.to_shelf || '-',
                wt: s.weight_kg !== undefined ? Number(s.weight_kg) : '-',
                cbm: s.cbm !== undefined ? Number(s.cbm) : '-',
                seq: s.pkg_sequence || '-', pack: s.packaging_type || '-', ship: s.shipping_type || '-',
                diff: diffText || '-', details: m.cleanDetails || '-', date: formatDateExact(l.created_at)
            };
        })
    });
    showToast('تم تصدير سجل الحركات عالي الدقة (20 عموداً) بنجاح', 'success');
});

// ==========================================
// 16. إصلاح ترتيب الأرشيف حسب أحدث تسليم + جلب كامل الشحنات بدون حد 1000 صف
// ==========================================
async function fetchAllTableRows(table, filterCol, filterVal, orderCol) {
    let all = [];
    let from = 0;
    const step = 1000;
    while (true) {
        let q = supabaseClient
            .from(table)
            .select('*')
            .order(orderCol, { ascending: false, nullsFirst: false })
            .range(from, from + step - 1);
        if (filterCol) q = q.eq(filterCol, filterVal);
        const { data, error } = await q;
        if (error) throw error;
        if (!data || data.length === 0) break;
        all = all.concat(data);
        if (data.length < step) break;
        from += step;
    }
    return all;
}

function sortArchiveByLatestDelivery(list) {
    return [...list].sort((a, b) => {
        const ta = a.delivered_at ? new Date(a.delivered_at).getTime() : (a.created_at ? new Date(a.created_at).getTime() : 0);
        const tb = b.delivered_at ? new Date(b.delivered_at).getTime() : (b.created_at ? new Date(b.created_at).getTime() : 0);
        return tb - ta;
    });
}

fetchAllData = async function() {
    try {
        const [activeRows, deliveredRows, logsRes] = await Promise.all([
            fetchAllTableRows('shipments', 'status', 'in_warehouse', 'created_at'),
            fetchAllTableRows('shipments', 'status', 'delivered', 'delivered_at'),
            supabaseClient
                .from('audit_logs')
                .select('*')
                .order('created_at', { ascending: false })
                .limit(2000)
        ]);

        shipments = activeRows || [];
        archive = sortArchiveByLatestDelivery(deliveredRows || []);
        if (!logsRes.error) auditLogs = logsRes.data || [];

        syncDot.classList.remove('offline');
        syncDot.classList.add('online');
        syncDot.title = 'متصل بقاعدة البيانات (مزامنة لحظية)';

        syncCargo3D();
        if (currentShelfId && !shelfDrawer.classList.contains('hidden')) renderDrawerList();
        if (!auditModal.classList.contains('hidden')) renderAuditList();
        if (!archiveModal.classList.contains('hidden')) renderArchiveList();
        if (typeof storageModal !== 'undefined' && !storageModal.classList.contains('hidden')) updateStorageStats();
        if (searchInput && searchInput.value.trim()) {
            searchInput.dispatchEvent(new Event('input'));
        }
    } catch (err) {
        console.error('Supabase fetch error:', err);
        syncDot.classList.remove('online');
        syncDot.classList.add('offline');
        syncDot.title = 'خطأ في الاتصال بقاعدة البيانات';
    }
};

getFilteredArchive = function() {
    const q = archiveSearchInput.value.trim().toLowerCase();
    const dMode = archiveDateFilter.value;
    const dFrom = archiveDateFrom.value;
    const dTo = archiveDateTo.value;

    const filtered = archive.filter(a => {
        const matchDate = matchesDateFilter(a.delivered_at || a.created_at, dMode, dFrom, dTo);
        const matchQ = !q ||
            (a.tracking_number && a.tracking_number.toLowerCase().includes(q)) ||
            (a.pkg_code && a.pkg_code.toLowerCase().includes(q)) ||
            (a.client_name && a.client_name.toLowerCase().includes(q)) ||
            (a.client_code && a.client_code.toLowerCase().includes(q)) ||
            (a.shelf_id && a.shelf_id.toLowerCase().includes(q));
        return matchDate && matchQ;
    });

    // ضمان ظهور أحدث شحنة مُسلّمة أول واحدة دائماً
    return sortArchiveByLatestDelivery(filtered);
};

// تحديث فوري لبيانات الأرشيف عند فتح النافذة لضمان عرض آخر تسليم لحظياً
document.getElementById('open-archive-btn')?.addEventListener('click', () => {
    fetchAllData();
});

// ==========================================
// 17. محرك الحضور والشخصيات المزدوج السلس (بدون تقطيع أو مسح مسار)
// ==========================================
const MY_SESSION_ID = sessionStorage.getItem('wh_session_id') ||
    (() => {
        const id = 'SES-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
        sessionStorage.setItem('wh_session_id', id);
        return id;
    })();

const liveUsersCache = new Map(); // session_id -> { ...user, localSeenAt, dbLastSeen, lastBroadcastAt }
let heartbeatTimer = null;
let pollPresenceTimer = null;
let dbPushDebounce = null;
let presenceTableReady = true;
let lastPresenceDomHash = '';

const _origHasPermAv = hasPerm;
hasPerm = function(key) {
    if (!currentUser) return false;
    if (currentUser.is_admin) return true;
    if (key === 'show_avatar') return currentUser.permissions?.show_avatar !== false;
    return _origHasPermAv(key);
};

// بصمة ثابتة للملابس (تمنع إعادة بناء الشخصية بسبب اختلاف ترتيب مفاتيح JSONB في Supabase)
function getAvatarSignature(displayName, rawCfg) {
    const c = { ...DEFAULT_AVATAR, ...(rawCfg || {}) };
    return [
        String(displayName || ''),
        String(c.gender || 'male'),
        String(c.skin || ''),
        String(c.hairStyle || 'short'),
        String(c.hairColor || ''),
        String(c.shirtColor || ''),
        String(c.pantsColor || ''),
        String(c.accessory || 'none')
    ].join('|');
}

// إزاحة ثابتة لكل جلسة حتى لا يتحرك الموظف من مكانه عند دخول موظف آخر
function getSessionOffset(sessionId) {
    let hash = 0;
    for (let i = 0; i < sessionId.length; i++) {
        hash = ((hash << 5) - hash) + sessionId.charCodeAt(i);
        hash |= 0;
    }
    const slot = Math.abs(hash) % 6;
    return {
        x: ((slot % 3) - 1) * 0.42,
        z: (Math.floor(slot / 3) - 0.5) * 0.42
    };
}

function findNearestZoneNode(pos) {
    let bestNode = 'room1';
    let bestDist = Infinity;
    Object.entries(ZONE_NODES).forEach(([name, coords]) => {
        const d = Math.hypot(pos.x - coords.x, pos.z - coords.z);
        if (d < bestDist) {
            bestDist = d;
            bestNode = name;
        }
    });
    return bestNode;
}

function buildSmoothAvatarPath(av, targetZone, sessionId) {
    const startNode = (av.path && av.path.length > 0)
        ? findNearestZoneNode(av.group.position)
        : (av.currentZone || 'room1');

    const rawPath = computeZonePath(startNode, targetZone);
    const offset = getSessionOffset(sessionId);

    // إذا كان الموظف بعيداً عن نقطة البداية الوسطية، نضيفها أولاً ليمر عبر الباب بدون اختراق الجدار
    const startCoords = ZONE_NODES[startNode];
    const finalPath = [];
    if (startCoords && av.path && av.path.length > 0) {
        const distToStart = Math.hypot(av.group.position.x - startCoords.x, av.group.position.z - startCoords.z);
        if (distToStart > 0.7 && rawPath.length > 0) {
            const distToFirst = Math.hypot(av.group.position.x - rawPath[0].x, av.group.position.z - rawPath[0].z);
            if (distToStart < distToFirst) {
                finalPath.push(new THREE.Vector3(startCoords.x, 0, startCoords.z));
            }
        }
    }

    rawPath.forEach(pt => finalPath.push(pt.clone()));
    if (finalPath.length) {
        const lastPt = finalPath[finalPath.length - 1];
        lastPt.x += offset.x;
        lastPt.z += offset.z;
    }
    return finalPath;
}

function buildMyPresencePayload() {
    if (!currentUser) return null;
    return {
        session_id: MY_SESSION_ID,
        username: currentUser.username,
        display_name: currentUser.display_name,
        zone: myCurrentZone || 'room1',
        activity: currentActivityText || 'متصل الآن',
        avatar: currentUser.avatar || DEFAULT_AVATAR,
        show_avatar: hasPerm('show_avatar'),
        last_seen: new Date().toISOString()
    };
}

function upsertCachedUser(record, source) {
    if (!record || !record.session_id) return;
    const now = Date.now();
    const prev = liveUsersCache.get(record.session_id);

    // منع تحديث قاعدة البيانات المتأخر من إرجاع الموظف لغرفته القديمة أثناء سيره
    if (source === 'db' && prev && prev.lastBroadcastAt && (now - prev.lastBroadcastAt < 6500)) {
        prev.dbLastSeen = record.last_seen || prev.dbLastSeen;
        if (record.last_seen && record.last_seen !== prev.dbLastSeen) {
            prev.localSeenAt = now;
        }
        return;
    }

    const dbChanged = !prev || (record.last_seen && record.last_seen !== prev.dbLastSeen);
    const nextLocalSeen = (source === 'broadcast' || source === 'local' || dbChanged)
        ? now
        : (prev?.localSeenAt || now);

    liveUsersCache.set(record.session_id, {
        ...record,
        dbLastSeen: source === 'db' ? record.last_seen : (prev?.dbLastSeen || record.last_seen),
        localSeenAt: nextLocalSeen,
        lastBroadcastAt: source === 'broadcast' ? now : (prev?.lastBroadcastAt || 0)
    });
}

function renderOnlinePresenceAndAvatars() {
    const now = Date.now();
    const activeList = [];

    // الاعتماد على localSeenAt (التوقيت المحلي) لمنع أي اختفاء بسبب فرق الساعات بين الأجهزة
    liveUsersCache.forEach((u, sid) => {
        if (sid !== MY_SESSION_ID && (now - (u.localSeenAt || 0) > 35000)) {
            liveUsersCache.delete(sid);
        } else {
            activeList.push(u);
        }
    });

    activeList.sort((a, b) => {
        if (a.session_id === MY_SESSION_ID) return -1;
        if (b.session_id === MY_SESSION_ID) return 1;
        return (b.localSeenAt || 0) - (a.localSeenAt || 0);
    });

    const countEl = document.getElementById('online-count-text');
    if (countEl) countEl.textContent = `${activeList.length} متصل`;

    // تحديث قائمة المتواجدين فقط عند حدوث تغيير فعلي للحفاظ على 60 FPS
    const domHash = activeList.map(u => `${u.session_id}:${u.display_name}:${u.activity}`).join('||');
    if (domHash !== lastPresenceDomHash) {
        lastPresenceDomHash = domHash;
        const listEl = document.getElementById('presence-list');
        if (listEl) {
            listEl.innerHTML = activeList.length ? '' : '<div class="empty-msg">لا يوجد متصلون</div>';
            activeList.forEach(u => {
                const isMe = u.session_id === MY_SESSION_ID;
                const row = document.createElement('div');
                row.className = 'presence-user-row';
                row.style.cursor = 'pointer';
                row.title = 'اضغط للانتقال بالكاميرا إلى مكان هذا الموظف';
                row.dataset.focusSession = u.session_id;
                row.innerHTML = `
                    <div class="presence-user-top">
                        <span class="live-dot"></span>
                        <span>${escHtml(u.display_name)} ${isMe ? '(أنت)' : ''}</span>
                    </div>
                    <div class="presence-activity">${escHtml(u.activity || 'متصل الآن')}</div>
                `;
                listEl.appendChild(row);
            });
        }
    }

    const seenSessions = new Set();
    activeList.forEach(u => {
        if (u.show_avatar === false) return;
        seenSessions.add(u.session_id);

        const cfgKey = getAvatarSignature(u.display_name, u.avatar);
        const targetZone = ZONE_NODES[u.zone] ? u.zone : 'room1';
        let av = activeAvatars.get(u.session_id);

        if (!av || av.configKey !== cfgKey) {
            const offset = getSessionOffset(u.session_id);
            const oldPos = av
                ? av.group.position.clone()
                : new THREE.Vector3(
                    (ZONE_NODES[targetZone]?.x || 0.8) + offset.x,
                    0,
                    (ZONE_NODES[targetZone]?.z || 0.5) + offset.z
                );
            const oldRotY = av ? av.group.rotation.y : 0;
            const oldPath = av ? av.path : [];
            const oldZone = av ? av.currentZone : targetZone;
            const oldPhase = av ? (av.walkPhase || 0) : 0;
            const oldSpeed = av ? (av.currentSpeed || 0) : 0;

            if (av) scene.remove(av.group);

            const built = createRobloxAvatarMesh(u.display_name, u.avatar);
            built.group.position.copy(oldPos);
            built.group.rotation.y = oldRotY;
            scene.add(built.group);

            av = {
                group: built.group,
                limbs: built.limbs,
                path: oldPath,
                currentZone: oldZone,
                configKey: cfgKey,
                walkPhase: oldPhase,
                currentSpeed: oldSpeed
            };
            activeAvatars.set(u.session_id, av);
        }

        // بدء المشي السلس فقط عند تغيّر الغرفة فعلياً (بدون قطع مسار قائم لنفس الغرفة)
        if (av.currentZone !== targetZone) {
            av.path = buildSmoothAvatarPath(av, targetZone, u.session_id);
            av.currentZone = targetZone;
        }
    });

    activeAvatars.forEach((av, key) => {
        if (!seenSessions.has(key)) {
            scene.remove(av.group);
            activeAvatars.delete(key);
        }
    });
}

document.getElementById('presence-list')?.addEventListener('click', (e) => {
    const row = e.target.closest('.presence-user-row[data-focus-session]');
    if (!row) return;
    const av = activeAvatars.get(row.dataset.focusSession);
    if (!av) return;
    const p = av.group.position;
    cameraAnim = {
        startPos: camera.position.clone(),
        endPos: new THREE.Vector3(p.x + 3.2, 4.2, p.z + 3.8),
        startTarget: controls.target.clone(),
        endTarget: new THREE.Vector3(p.x, 1.2, p.z),
        progress: 0
    };
});

async function pullPresenceFromDB() {
    if (!presenceTableReady || !currentUser) return;
    const { data, error } = await supabaseClient.from('warehouse_presence').select('*');

    if (error) {
        if (error.code === '42P01' || String(error.message || '').includes('warehouse_presence')) {
            presenceTableReady = false;
        }
        return;
    }

    const rows = data || [];
    const now = Date.now();
    // نستخدم أحدث توقيت في الجدول كمرجع لتجاوز أي فرق ساعة بين جهازك وجهاز صديقك
    const latestRowTs = rows.reduce((mx, r) => Math.max(mx, new Date(r.last_seen || 0).getTime()), 0);

    rows.forEach(row => {
        if (row.session_id === MY_SESSION_ID) return;
        const rowTs = new Date(row.last_seen || 0).getTime();
        const isFresh = (latestRowTs - rowTs < 35000) || (Math.abs(now - rowTs) < 35000);
        if (isFresh) {
            upsertCachedUser(row, 'db');
        }
    });

    renderOnlinePresenceAndAvatars();
}

async function pushPresenceToDB(payload) {
    if (!presenceTableReady || !payload) return;
    const { error } = await supabaseClient
        .from('warehouse_presence')
        .upsert(payload, { onConflict: 'session_id' });
    if (error && (error.code === '42P01' || String(error.message || '').includes('warehouse_presence'))) {
        presenceTableReady = false;
    }
}

broadcastMyPresence = async function(immediateDb = false) {
    const payload = buildMyPresencePayload();
    if (!payload) return;

    upsertCachedUser(payload, 'local');
    renderOnlinePresenceAndAvatars();

    if (presenceChannel) {
        presenceChannel.send({ type: 'broadcast', event: 'state', payload }).catch(() => {});
    }

    if (immediateDb) {
        clearTimeout(dbPushDebounce);
        await pushPresenceToDB(payload);
    } else {
        clearTimeout(dbPushDebounce);
        dbPushDebounce = setTimeout(() => pushPresenceToDB(payload), 150);
    }
};

let lastActivityKey = '';
updateMyActivity = function(activityText, newZone = null) {
    const nextZone = (newZone && ZONE_NODES[newZone]) ? newZone : myCurrentZone;
    const nextText = activityText || currentActivityText;
    const key = `${nextZone}|${nextText}`;
    if (key === lastActivityKey) return;
    lastActivityKey = key;

    currentActivityText = nextText;
    myCurrentZone = nextZone;
    broadcastMyPresence(false);
};

setupPresenceChannel = function() {
    if (!currentUser) return;

    if (presenceChannel) supabaseClient.removeChannel(presenceChannel);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (pollPresenceTimer) clearInterval(pollPresenceTimer);

    activeAvatars.forEach(av => scene.remove(av.group));
    activeAvatars.clear();
    liveUsersCache.clear();
    lastPresenceDomHash = '';

    const initialPayload = buildMyPresencePayload();
    if (initialPayload) {
        upsertCachedUser(initialPayload, 'local');
        renderOnlinePresenceAndAvatars();
    }

    presenceChannel = supabaseClient.channel('warehouse-avatars-live-v3', {
        config: {
            broadcast: { self: false },
            presence: { key: MY_SESSION_ID }
        }
    });

    presenceChannel
        .on('broadcast', { event: 'state' }, ({ payload }) => {
            if (!payload || !payload.session_id || payload.session_id === MY_SESSION_ID) return;
            upsertCachedUser(payload, 'broadcast');
            renderOnlinePresenceAndAvatars();
        })
        .on('broadcast', { event: 'hello' }, ({ payload }) => {
            if (payload && payload.session_id && payload.session_id !== MY_SESSION_ID) {
                upsertCachedUser(payload, 'broadcast');
                renderOnlinePresenceAndAvatars();
            }
            const mine = buildMyPresencePayload();
            if (mine && presenceChannel) {
                presenceChannel.send({ type: 'broadcast', event: 'state', payload: mine }).catch(() => {});
            }
        })
        .on('broadcast', { event: 'bye' }, ({ payload }) => {
            if (payload && payload.session_id) {
                liveUsersCache.delete(payload.session_id);
                renderOnlinePresenceAndAvatars();
            }
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'warehouse_presence' }, (change) => {
            if (change.eventType === 'DELETE' && change.old?.session_id) {
                liveUsersCache.delete(change.old.session_id);
                renderOnlinePresenceAndAvatars();
            } else if (change.new && change.new.session_id && change.new.session_id !== MY_SESSION_ID) {
                upsertCachedUser(change.new, 'db');
                renderOnlinePresenceAndAvatars();
            }
        })
        .subscribe(async (status) => {
            if (status === 'SUBSCRIBED') {
                const mine = buildMyPresencePayload();
                if (mine) {
                    presenceChannel.send({ type: 'broadcast', event: 'hello', payload: mine }).catch(() => {});
                    await pushPresenceToDB(mine);
                    await pullPresenceFromDB();
                }
            } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
                setTimeout(() => { if (currentUser) setupPresenceChannel(); }, 4000);
            }
        });

    heartbeatTimer = setInterval(async () => {
        if (!currentUser) return;
        const mine = buildMyPresencePayload();
        if (!mine) return;
        upsertCachedUser(mine, 'local');
        if (presenceChannel) {
            presenceChannel.send({ type: 'broadcast', event: 'state', payload: mine }).catch(() => {});
        }
        await pushPresenceToDB(mine);
    }, 8000);

    pollPresenceTimer = setInterval(() => {
        if (currentUser) pullPresenceFromDB();
    }, 6000);

    pullPresenceFromDB();
};

document.addEventListener('click', (e) => {
    const navBtn = e.target.closest('.nav-btn[data-view]');
    if (!navBtn || !currentUser) return;
    updateMyActivity(`يتحرك إلى: ${navBtn.textContent.trim()}`, navBtn.dataset.view);
});

document.addEventListener('visibilitychange', () => {
    if (!document.hidden && currentUser) {
        broadcastMyPresence(true);
        pullPresenceFromDB();
    }
});

async function leaveWarehouseSession() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (pollPresenceTimer) clearInterval(pollPresenceTimer);
    if (presenceChannel) {
        presenceChannel.send({ type: 'broadcast', event: 'bye', payload: { session_id: MY_SESSION_ID } }).catch(() => {});
    }
    if (presenceTableReady) {
        try { await supabaseClient.from('warehouse_presence').delete().eq('session_id', MY_SESSION_ID); } catch (_) {}
    }
}

const _origLogoutForPresence = logoutUser;
logoutUser = function() {
    leaveWarehouseSession();
    liveUsersCache.clear();
    activeAvatars.forEach(av => scene.remove(av.group));
    activeAvatars.clear();
    _origLogoutForPresence();
};

window.addEventListener('beforeunload', () => {
    leaveWarehouseSession();
});

// ==========================================
// 19. الحزمة الشاملة النهائية:
//     1) صلاحيتا نسخ رقم التتبع + مركز العملاء والشحنات
//     2) زر نسخ رقم الشحنة الرئيسية في كل مكان (بصلاحية)
//     3) مركز العملاء والشحنات المتكامل (عرض الكل + التفاصيل + التسليم المباشر)
//     4) إصلاح زوايا الكاميرا لجميع الغرف والممر بدون اصطدام بالجدران
//     5) طباعة التحليلات والرسوم البيانية كـ PDF تنفيذي احترافي
//     6) تقسيم النسخ الاحتياطي (الموجود بالمخزن فقط + الشامل لكل شيء)
//     7) البحث الشامل بجميع المعلومات + نافذة دليل البحث (؟) + تثبيت طبقات النوافذ
// ==========================================

// ------------------------------------------
// 1. تثبيت أولوية طبقات النوافذ (التفاصيل الدقيقة والصور والتأكيد فوق الكل دائماً)
// ------------------------------------------
if (typeof forensicModal !== 'undefined' && forensicModal) forensicModal.style.zIndex = '75';
if (typeof photoViewerModal !== 'undefined' && photoViewerModal) photoViewerModal.style.zIndex = '85';
if (typeof dialogModal !== 'undefined' && dialogModal) dialogModal.style.zIndex = '95';

// ------------------------------------------
// 2. إضافة الصلاحيتين الجديدتين للوحة المدير (نسخ رقم التتبع + مركز العملاء والشحنات)
// ------------------------------------------
if (typeof PERM_LABELS !== 'undefined' && Array.isArray(PERM_LABELS)) {
    if (!PERM_LABELS.some(p => p.key === 'copy_tracking')) {
        PERM_LABELS.push({ key: 'copy_tracking', label: 'نسخ رقم الشحنة الرئيسية' });
    }
    if (!PERM_LABELS.some(p => p.key === 'view_clients_dir')) {
        PERM_LABELS.push({ key: 'view_clients_dir', label: 'دليل العملاء والشحنات' });
    }
}

const _prevHasPerm19 = hasPerm;
hasPerm = function(key) {
    if (!currentUser) return false;
    if (currentUser.is_admin) return true;
    if (key === 'copy_tracking' || key === 'view_clients_dir') {
        return currentUser.permissions?.[key] !== false;
    }
    return _prevHasPerm19(key);
};

const _prevApplyPerms19 = applyPermissionsUI;
applyPermissionsUI = function() {
    _prevApplyPerms19();
    const clientsBtn = document.getElementById('open-clients-btn');
    if (clientsBtn) clientsBtn.classList.toggle('hidden', !hasPerm('view_clients_dir'));
    if (currentShelfId && !shelfDrawer.classList.contains('hidden')) renderDrawerList();
    if (!clientsModal.classList.contains('hidden')) renderClientsDirectory();
};

// ------------------------------------------
// 3. زر نسخ رقم الشحنة الرئيسية (بصلاحية copy_tracking) في جميع الشاشات
// ------------------------------------------
function copyTextReliable(text) {
    const val = String(text || '').trim();
    if (!val) return Promise.resolve(false);
    if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(val).then(() => true).catch(() => fallbackCopyText(val));
    }
    return Promise.resolve(fallbackCopyText(val));
}

function fallbackCopyText(val) {
    try {
        const ta = document.createElement('textarea');
        ta.value = val;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        return true;
    } catch (_) {
        return false;
    }
}

function buildCopyTrkBtnHtml(trackingNumber) {
    if (!hasPerm('copy_tracking') || !trackingNumber) return '';
    return `<button type="button" class="btn-copy-trk" data-copy-trk="${escHtml(trackingNumber)}" title="نسخ رقم الشحنة الرئيسية: ${escHtml(trackingNumber)}">📋 نسخ التتبع</button>`;
}

document.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-copy-trk]');
    if (!btn) return;
    e.stopPropagation();
    if (!hasPerm('copy_tracking')) {
        showToast('ليس لديك صلاحية نسخ أرقام الشحنات', 'error');
        return;
    }
    const trk = btn.dataset.copyTrk || '';
    const ok = await copyTextReliable(trk);
    if (ok) {
        const orig = btn.textContent;
        btn.classList.add('copied');
        btn.textContent = '✓ تم النسخ';
        showToast(`تم نسخ رقم الشحنة الرئيسية: ${trk}`, 'success');
        setTimeout(() => {
            btn.classList.remove('copied');
            btn.textContent = orig;
        }, 1400);
    } else {
        showToast('تعذر النسخ التلقائي للحافظة', 'error');
    }
});

function injectCopyBtnIntoCard(card, item) {
    if (!card || !item || !item.tracking_number || !hasPerm('copy_tracking')) return;
    const topRow = card.querySelector('.shipment-top-row');
    if (!topRow || topRow.querySelector('button[data-copy-trk]')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-copy-trk';
    btn.dataset.copyTrk = item.tracking_number;
    btn.title = `نسخ رقم الشحنة الرئيسية: ${item.tracking_number}`;
    btn.textContent = '📋 نسخ التتبع';
    topRow.appendChild(btn);
}

// ------------------------------------------
// 4. محرك البحث الشامل بجميع المعلومات + نافذة دليل البحث (؟)
// ------------------------------------------
function buildSearchableText(item) {
    if (!item) return '';
    const room = shelfRegistry.get(item.shelf_id)?.room || '';
    const w = Number(item.weight_kg || 0);
    const c = Number(item.cbm || 0);
    const notesThread = Array.isArray(item.case_notes)
        ? item.case_notes.map(n => `${n.text || ''} ${n.author || ''}`).join(' ')
        : '';

    const tags = [];
    if (item.status !== 'delivered' && isAging(item.created_at)) tags.push('متأخر متأخرة aging');
    if (typeof detectShipmentAnomalies === 'function' && detectShipmentAnomalies(item).length > 0) tags.push('تناقض تناقضات anomaly');
    if (item.packaging_type === 'راجع' || (item.notes && item.notes.includes('راجع'))) tags.push('راجع returned');
    if (String(item.tracking_number || '').startsWith('UNKNOWN-') || (item.notes && item.notes.includes('غير معلوم'))) tags.push('غير معلوم unknown');
    if (item.notes && (item.notes.includes('الوضع العميق') || item.notes.includes('استخراج عميق'))) tags.push('الوضع العميق عميق deep');
    if (item.photo_url || item.ai_sticker_url) tags.push('صورة مصور photo');

    const dateIn = item.created_at ? `${formatDate(item.created_at)} ${String(item.created_at).slice(0, 10)}` : '';
    const dateOut = item.delivered_at ? `${formatDate(item.delivered_at)} ${String(item.delivered_at).slice(0, 10)}` : '';

    return [
        item.tracking_number,
        item.pkg_code,
        item.client_name,
        item.client_code,
        item.shelf_id,
        room,
        `${w} ${w.toFixed(2)} ${w.toFixed(3)} ${w}kg kg`,
        `${c} ${c.toFixed(3)} ${c.toFixed(4)} ${c}cbm cbm`,
        item.pkg_sequence,
        item.packaging_type,
        item.shipping_type,
        item.goods_type,
        item.shipment_date,
        item.notes,
        notesThread,
        dateIn,
        dateOut,
        tags.join(' ')
    ].filter(Boolean).join(' ').toLowerCase();
}

function matchesUniversalSearch(item, rawQuery) {
    const q = String(rawQuery || '').trim().toLowerCase();
    if (!q) return true;
    const haystack = buildSearchableText(item);
    const tokens = q.split(/\s+/).filter(Boolean);
    return tokens.every(tok => haystack.includes(tok));
}

// ربط نافذة دليل البحث (؟) والوسوم السريعة
const searchHelpBtn = document.getElementById('search-help-btn');
const searchHelpPopover = document.getElementById('search-help-popover');
const closeSearchHelpBtn = document.getElementById('close-search-help-btn');

if (searchHelpBtn && searchHelpPopover) {
    searchHelpBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willShow = searchHelpPopover.classList.contains('hidden');
        searchHelpPopover.classList.toggle('hidden', !willShow);
        searchHelpBtn.classList.toggle('active', willShow);
    });
    closeSearchHelpBtn?.addEventListener('click', () => {
        searchHelpPopover.classList.add('hidden');
        searchHelpBtn.classList.remove('active');
    });
    document.addEventListener('click', (e) => {
        if (!searchHelpPopover.classList.contains('hidden') &&
            !searchHelpPopover.contains(e.target) &&
            e.target !== searchHelpBtn) {
            searchHelpPopover.classList.add('hidden');
            searchHelpBtn.classList.remove('active');
        }
    });
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !searchHelpPopover.classList.contains('hidden')) {
            searchHelpPopover.classList.add('hidden');
            searchHelpBtn.classList.remove('active');
        }
    });
    searchHelpPopover.addEventListener('click', (e) => {
        const tagBtn = e.target.closest('.sh-tag[data-quick-search]');
        if (!tagBtn) return;
        searchInput.value = tagBtn.dataset.quickSearch;
        searchHelpPopover.classList.add('hidden');
        searchHelpBtn.classList.remove('active');
        searchInput.dispatchEvent(new Event('input'));
        searchInput.focus();
    });
}

// ترقية البحث الرئيسي العلوي ليبحث بكل الحقول + تحديث بطاقة النتائج والتمييز الأخضر
let lastUniversalMatchedItems = [];

searchInput.addEventListener('input', () => {
    const q = searchInput.value.trim();
    if (!q) {
        lastUniversalMatchedItems = [];
        if (currentShelfId && !shelfDrawer.classList.contains('hidden')) renderDrawerList();
        return;
    }

    // إذا كان البحث اسم طابق مطابق تماماً، نترك السلوك الافتراضي يفتحه
    if (ALL_SHELVES.map(x => x.toLowerCase()).includes(q.toLowerCase())) {
        lastUniversalMatchedItems = [];
        return;
    }

    const matched = shipments.filter(s => matchesUniversalSearch(s, q));
    lastUniversalMatchedItems = matched;

    if (!matched.length) {
        clientCard.classList.add('hidden');
        return;
    }

    const totals = calculateUniqueTotals(matched);
    const shelves = [...new Set(matched.map(s => s.shelf_id).filter(Boolean))];
    const uniqueClients = [...new Set(matched.map(s => (s.client_code || s.client_name || '').trim()).filter(Boolean))];

    const nameEl = document.getElementById('client-card-name');
    const codeEl = document.getElementById('client-card-code');
    const countEl = document.getElementById('client-card-count');
    const weightEl = document.getElementById('client-card-weight');
    const cbmEl = document.getElementById('client-card-cbm');
    const shelvesWrap = document.getElementById('client-card-shelves');
    const pathBar = document.getElementById('path-info-bar');

    if (uniqueClients.length === 1) {
        nameEl.textContent = matched[0].client_name || 'بدون اسم';
        codeEl.textContent = matched[0].client_code ? `كود: ${matched[0].client_code}` : `بحث: ${q}`;
    } else {
        nameEl.textContent = `نتائج البحث: "${q}"`;
        codeEl.textContent = `${uniqueClients.length} عميل — في ${shelves.length} طابق`;
    }

    countEl.textContent = matched.length;
    weightEl.textContent = `${totals.totalWeight.toFixed(2)} kg`;
    cbmEl.textContent = `${totals.totalCbm.toFixed(4)} CBM`;

    shelvesWrap.innerHTML = '';
    shelves.forEach(sh => {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'shelf-pill';
        pill.textContent = sh;
        pill.addEventListener('click', () => {
            focusOnShelf(sh);
            openShelfDrawer(sh);
        });
        shelvesWrap.appendChild(pill);
    });

    if (pathBar) {
        pathBar.innerHTML = `<span>تم العثور على ${matched.length} طرد موزعة على ${shelves.length} طابق</span>`;
    }

    const hintEl = document.getElementById('enter-hint-bar');
    if (hintEl) {
        hintEl.innerHTML = `اضغط <strong>Enter</strong> للتنقل السريع بين الرفوف (${shelves.length} رف)`;
    }

    clientCard.classList.remove('hidden');
    if (currentShelfId && !shelfDrawer.classList.contains('hidden')) renderDrawerList();
});

replaceBtnAndBind('client-whatsapp-btn', () => {
    const items = lastUniversalMatchedItems.length ? lastUniversalMatchedItems : [];
    if (!items.length) { showToast('لا توجد طرود محددة للنسخ', 'warning'); return; }
    copyWhatsAppMessage(items, items[0].client_name, items[0].client_code);
});

// ترقية التمييز الأخضر + حقن زر نسخ التتبع داخل الدرج والأرشيف والمتابعة والتفاصيل الدقيقة
const _prevRenderDrawer19 = renderDrawerList;
renderDrawerList = function() {
    _prevRenderDrawer19();
    const globalQ = (searchInput?.value || '').trim();
    const isExactShelf = ALL_SHELVES.map(x => x.toLowerCase()).includes(globalQ.toLowerCase());

    shelfShipmentsList.querySelectorAll('.shipment-card').forEach(card => {
        const idBtn = card.querySelector('button[data-id]');
        if (!idBtn) return;
        const item = shipments.find(s => s.id === idBtn.dataset.id);
        if (!item) return;

        injectCopyBtnIntoCard(card, item);

        if (globalQ && !isExactShelf && matchesUniversalSearch(item, globalQ)) {
            card.classList.add('search-match');
            const topRow = card.querySelector('.shipment-top-row');
            if (topRow && !topRow.querySelector('.badge-match')) {
                const mBadge = document.createElement('span');
                mBadge.className = 'badge-match';
                mBadge.textContent = 'مطابق للبحث';
                topRow.insertBefore(mBadge, topRow.children[2] || null);
            }
        }
    });

    // ترتيب البطاقات المطابقة للبحث الشامل للأعلى داخل الطابق
    if (globalQ && !isExactShelf) {
        const cards = Array.from(shelfShipmentsList.querySelectorAll('.shipment-card'));
        const matchedCards = cards.filter(c => c.classList.contains('search-match'));
        matchedCards.reverse().forEach(c => shelfShipmentsList.prepend(c));
    }

    applyDrawerLocalFilter();
};

applyDrawerLocalFilter = function() {
    const q = (drawerSearchInput?.value || '').trim();
    const filterMode = drawerFilterSelect?.value || 'all';
    if (drawerClearSearch) drawerClearSearch.classList.toggle('hidden', !q);

    const cards = shelfShipmentsList.querySelectorAll('.shipment-card');
    let visibleCount = 0;

    cards.forEach(card => {
        const idBtn = card.querySelector('button[data-id]');
        const item = idBtn ? shipments.find(s => s.id === idBtn.dataset.id) : null;
        const matchQ = !q || (item ? matchesUniversalSearch(item, q) : card.textContent.toLowerCase().includes(q.toLowerCase()));

        let matchMode = true;
        if (filterMode === 'anomaly') matchMode = card.dataset.hasAnomaly === '1';
        else if (filterMode === 'deep') matchMode = Boolean(card.querySelector('.badge-deep'));
        else if (filterMode === 'aging') matchMode = card.classList.contains('aging');
        else if (filterMode === 'returned') matchMode = Boolean(card.querySelector('.badge-returned'));
        else if (filterMode === 'unknown') matchMode = Boolean(card.querySelector('.badge-unknown'));

        const show = matchQ && matchMode;
        card.classList.toggle('hidden', !show);
        if (show) visibleCount++;
    });

    let emptyFilterMsg = shelfShipmentsList.querySelector('.local-empty-msg');
    if (cards.length > 0 && visibleCount === 0) {
        if (!emptyFilterMsg) {
            emptyFilterMsg = document.createElement('div');
            emptyFilterMsg.className = 'empty-msg local-empty-msg';
            emptyFilterMsg.textContent = 'لا توجد طرود مطابقة للبحث داخل هذا الطابق';
            shelfShipmentsList.appendChild(emptyFilterMsg);
        }
    } else if (emptyFilterMsg) {
        emptyFilterMsg.remove();
    }
};

// البحث الشامل في الأرشيف + حقن زر نسخ التتبع في الأرشيف والمتابعة والتفاصيل الدقيقة
getFilteredArchive = function() {
    const q = archiveSearchInput.value.trim();
    const dMode = archiveDateFilter.value;
    const dFrom = archiveDateFrom.value;
    const dTo = archiveDateTo.value;

    const filtered = archive.filter(a => {
        if (!matchesDateFilter(a.delivered_at || a.created_at, dMode, dFrom, dTo)) return false;
        if (!q) return true;
        const deliveredBy = getDeliveredByActor(a) || '';
        return matchesUniversalSearch(a, q) || deliveredBy.toLowerCase().includes(q.toLowerCase());
    });
    return sortArchiveByLatestDelivery(filtered);
};

const _prevRenderArchive19 = renderArchiveList;
renderArchiveList = function() {
    _prevRenderArchive19();
    archiveList.querySelectorAll('.shipment-card').forEach(card => {
        const rBtn = card.querySelector('button[data-restore]');
        if (!rBtn) return;
        const item = archive.find(a => a.id === rBtn.dataset.restore);
        if (item) injectCopyBtnIntoCard(card, item);
    });
};

const _prevRenderAlerts19 = renderAlertsModal;
renderAlertsModal = function() {
    _prevRenderAlerts19();
    const listEl = document.getElementById('alerts-list');
    listEl.querySelectorAll('.shipment-card').forEach(card => {
        const fBtn = card.querySelector('button[data-forensic-ship]');
        if (!fBtn) return;
        const item = shipments.find(s => s.id === fBtn.dataset.forensicShip);
        if (item) injectCopyBtnIntoCard(card, item);
    });
};

const _prevOpenForensic19 = openShipmentForensic;
openShipmentForensic = function(shipId, opts = {}) {
    _prevOpenForensic19(shipId, opts);
    const item = shipments.find(s => s.id === shipId) || archive.find(a => a.id === shipId);
    if (!item || !item.tracking_number || !hasPerm('copy_tracking')) return;
    const secTitle = document.querySelector('#fsec-overview .forensic-section-title');
    if (secTitle && !secTitle.querySelector('button[data-copy-trk]')) {
        const wrap = document.createElement('div');
        wrap.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;';
        const opSpan = secTitle.querySelector('.badge-opid');
        if (opSpan) wrap.appendChild(opSpan);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-copy-trk';
        btn.dataset.copyTrk = item.tracking_number;
        btn.textContent = `📋 نسخ التتبع (${item.tracking_number})`;
        wrap.prepend(btn);
        secTitle.appendChild(wrap);
    }
};

// ------------------------------------------
// 5. تطوير مركز العملاء والشحنات الشامل (عرض الكل + التفاصيل + التسليم المباشر + الصلاحية)
// ------------------------------------------
let clientsHubMode = 'grouped'; // 'grouped' | 'all'
let selectedHubClientKey = null;

const clientsBackBtn = document.getElementById('clients-back-btn');
const clientsModalTitle = document.getElementById('clients-modal-title');
const clientsModalSubtitle = document.getElementById('clients-modal-subtitle');
const clientsModeSwitch = document.getElementById('clients-mode-switch');
const clientsViewGroupedBtn = document.getElementById('clients-view-grouped-btn');
const clientsViewAllBtn = document.getElementById('clients-view-all-btn');
const clientsToolbar = document.getElementById('clients-toolbar');
const clientsDetailView = document.getElementById('clients-detail-view');

// استبدال عنصر #clients-list لإزالة المستمع القديم الذي كان يغلق النافذة عند النقر
const _oldClientsListEl = document.getElementById('clients-list');
if (_oldClientsListEl) {
    const _freshClientsListEl = _oldClientsListEl.cloneNode(false);
    _oldClientsListEl.replaceWith(_freshClientsListEl);
}

function getClientGroupKey(s) {
    return (s.client_code || s.client_name || 'غير معلوم').trim().toUpperCase();
}

function buildHubShipmentCardHtml(item) {
    const aging = isAging(item.created_at);
    const anomalies = typeof detectShipmentAnomalies === 'function' ? detectShipmentAnomalies(item) : [];
    const room = shelfRegistry.get(item.shelf_id)?.room || '';
    const canDeliver = hasPerm('deliver');
    const copyBtn = buildCopyTrkBtnHtml(item.tracking_number);

    return `
        <div class="shipment-card ${aging ? 'aging' : ''}">
            <div class="shipment-top-row">
                <div class="shipment-code">${escHtml(item.pkg_code || item.tracking_number)}</div>
                ${copyBtn}
                <button type="button" class="btn-forensic" data-forensic-ship="${item.id}">🔍 التفاصيل الدقيقة</button>
                <span class="badge">طابق: ${escHtml(item.shelf_id || '-')}</span>
                ${aging ? '<span class="badge badge-danger">متأخرة</span>' : ''}
                ${anomalies.length ? `<span class="badge-anomaly ${anomalies.some(a => a.level === 'danger') ? 'danger' : ''}">⚠️ ${anomalies.length} تناقض</span>` : ''}
            </div>
            <div class="shipment-client">${escHtml(item.client_name || 'بدون اسم')} ${item.client_code ? `(${escHtml(item.client_code)})` : ''}</div>
            <div class="shipment-specs">
                <span class="spec-chip" dir="ltr">تتبع: ${escHtml(item.tracking_number || '-')}</span>
                <span class="spec-chip">${Number(item.weight_kg || 0)} kg</span>
                <span class="spec-chip">${Number(item.cbm || 0)} CBM</span>
                <span class="spec-chip">طرد ${escHtml(item.pkg_sequence || '1/1')}</span>
                <span class="spec-chip">${escHtml(item.packaging_type || 'كيس')}</span>
                ${item.shipping_type ? `<span class="spec-chip">${escHtml(item.shipping_type)}</span>` : ''}
                ${room ? `<span class="spec-chip">${escHtml(room)}</span>` : ''}
                ${item.photo_url ? `<button type="button" class="shipment-photo-btn" data-photo-id="${item.id}">📸 الصورة</button>` : ''}
            </div>
            ${item.goods_type ? `<div class="shipment-meta">البضاعة: ${escHtml(item.goods_type)}</div>` : ''}
            ${item.notes ? `<div class="shipment-meta">ملاحظة: ${escHtml(item.notes)}</div>` : ''}
            <div class="shipment-meta">تاريخ الإدخال: ${formatDate(item.created_at)} | مدة البقاء: ${calcDaysInWarehouse(item.created_at)}</div>
            <div class="shipment-actions">
                <button type="button" class="btn btn-primary" data-hub-jump="${escHtml(item.shelf_id)}" data-hub-trk="${escHtml(item.pkg_code || item.tracking_number)}">📍 للرف</button>
                <button type="button" class="btn btn-whatsapp" data-hub-wa-one="${item.id}">واتساب</button>
                ${canDeliver ? `<button type="button" class="btn btn-success" data-hub-deliver-one="${item.id}">✅ تسليم</button>` : ''}
            </div>
        </div>
    `;
}

async function deliverShipmentsFromHub(itemsList, labelDesc) {
    if (!hasPerm('deliver')) {
        showToast('ليس لديك صلاحية تسليم الشحنات', 'error');
        return;
    }
    if (!itemsList || !itemsList.length) return;

    const ok = await openCustomDialog({
        title: itemsList.length === 1 ? 'تأكيد تسليم الطرد' : `تأكيد تسليم ${itemsList.length} طرد`,
        message: itemsList.length === 1
            ? `هل تريد تسليم الطرد (${itemsList[0].pkg_code || itemsList[0].tracking_number}) للعميل (${itemsList[0].client_name || '-'}) ونقله لأرشيف المُسلّمة؟`
            : `هل تريد تسليم جميع طرود ${labelDesc} (${itemsList.length} طرد) دفعة واحدة ونقلها لأرشيف المُسلّمة؟`,
        type: 'success',
        confirmText: itemsList.length === 1 ? 'نعم، تسليم الآن' : `نعم، تسليم الكل (${itemsList.length})`,
        cancelText: 'إلغاء'
    });
    if (!ok) return;

    const ids = itemsList.map(s => s.id);
    const nowIso = new Date().toISOString();
    const { error } = await supabaseClient
        .from('shipments')
        .update({ status: 'delivered', delivered_at: nowIso })
        .in('id', ids);

    if (error) {
        showToast(`خطأ في التسليم: ${error.message}`, 'error');
        return;
    }

    for (const item of itemsList) {
        const before = sanitizeShipmentSnapshot(item);
        const after = { ...before, status: 'delivered', delivered_at: nowIso };
        await logAudit('تسليم', {
            tracking_number: item.tracking_number,
            pkg_code: item.pkg_code,
            client_code: item.client_code,
            client_name: item.client_name,
            from_shelf: item.shelf_id,
            source: itemsList.length === 1 ? 'تسليم مباشر من مركز العملاء' : `تسليم مجمّع من مركز العملاء (${itemsList.length} طرد)`,
            before,
            after,
            diff: computeFieldDiff(before, after),
            details: `تم التسليم من مركز العملاء والشحنات من طابق ${item.shelf_id}`
        });
    }

    showToast(itemsList.length === 1
        ? `تم تسليم ${itemsList[0].pkg_code || itemsList[0].tracking_number} ونقله للأرشيف!`
        : `تم تسليم ${itemsList.length} طرد ونقلها للأرشيف بنجاح!`, 'success');

    await fetchAllData();
}

function renderClientHubDetail(clientKey) {
    const items = shipments.filter(s => getClientGroupKey(s) === clientKey);
    const listEl = document.getElementById('clients-list');

    if (!items.length) {
        selectedHubClientKey = null;
        renderClientsDirectory();
        return;
    }

    const clientName = items[0].client_name || 'عميل غير محدد';
    const clientCode = items[0].client_code || '';
    const totals = calculateUniqueTotals(items);
    const shelves = [...new Set(items.map(s => s.shelf_id).filter(Boolean))];
    const canDeliver = hasPerm('deliver');

    clientsBackBtn?.classList.remove('hidden');
    clientsModeSwitch?.classList.add('hidden');
    clientsToolbar?.classList.add('hidden');
    listEl?.classList.add('hidden');
    clientsDetailView?.classList.remove('hidden');

    clientsModalTitle.textContent = `👤 ملف العميل: ${clientName} ${clientCode ? `(${clientCode})` : ''}`;
    clientsModalSubtitle.textContent = `جميع طروده الحالية في المخزن (${items.length} طرد) مع التفاصيل الدقيقة والتسليم المباشر`;

    document.getElementById('clients-stat-clients').textContent = '1';
    document.getElementById('clients-stat-pkgs').textContent = items.length;
    document.getElementById('clients-stat-weight').textContent = `${totals.totalWeight.toFixed(2)} kg`;
    document.getElementById('clients-stat-cbm').textContent = `${totals.totalCbm.toFixed(4)} CBM`;

    clientsDetailView.innerHTML = `
        <div class="client-hub-hero">
            <div class="client-hub-hero-info">
                <h3>${escHtml(clientName)} ${clientCode ? `<span class="badge">${escHtml(clientCode)}</span>` : ''}</h3>
                <div class="shipment-specs">
                    <span class="spec-chip">${items.length} طرد</span>
                    <span class="spec-chip">${totals.totalWeight.toFixed(2)} kg</span>
                    <span class="spec-chip">${totals.totalCbm.toFixed(4)} CBM</span>
                    <span class="spec-chip">الرفوف: ${shelves.join(' ، ')}</span>
                </div>
            </div>
            <div class="client-hub-actions">
                <button type="button" class="btn btn-primary" data-hub-locate-client="${escHtml(clientCode || clientName)}">🗺️ عرض المسار على 3D</button>
                <button type="button" class="btn btn-whatsapp" data-hub-wa-client="${escHtml(clientKey)}">💬 واتساب مجمّع</button>
                ${canDeliver ? `<button type="button" class="btn btn-success" data-hub-deliver-client="${escHtml(clientKey)}">✅ تسليم كل طرود العميل (${items.length})</button>` : ''}
            </div>
        </div>
        <div class="client-hub-ship-grid">
            ${items.map(buildHubShipmentCardHtml).join('')}
        </div>
    `;
}

renderClientsDirectory = function() {
    if (selectedHubClientKey) {
        renderClientHubDetail(selectedHubClientKey);
        return;
    }

    const listEl = document.getElementById('clients-list');
    clientsBackBtn?.classList.add('hidden');
    clientsModeSwitch?.classList.remove('hidden');
    clientsToolbar?.classList.remove('hidden');
    clientsDetailView?.classList.add('hidden');
    listEl?.classList.remove('hidden');

    clientsModalTitle.textContent = '👥 مركز العملاء والشحنات الشامل';
    clientsModalSubtitle.textContent = 'استعراض كل العملاء والشحنات مع النسخ، التفاصيل الدقيقة، والتسليم المباشر';

    const q = clientsSearchInput.value.trim();
    const sortBy = clientsSortSelect.value;
    const filteredShipments = shipments.filter(s => matchesUniversalSearch(s, q));

    // تحديث الإحصائيات الشاملة في أعلى النافذة
    const map = new Map();
    filteredShipments.forEach(s => {
        const key = getClientGroupKey(s);
        if (!map.has(key)) {
            map.set(key, { key, name: s.client_name || 'عميل غير محدد', code: s.client_code || '', items: [] });
        }
        const entry = map.get(key);
        if ((!entry.name || entry.name === 'عميل غير محدد') && s.client_name) entry.name = s.client_name;
        entry.items.push(s);
    });

    const overallTotals = calculateUniqueTotals(filteredShipments);
    document.getElementById('clients-stat-clients').textContent = map.size;
    document.getElementById('clients-stat-pkgs').textContent = filteredShipments.length;
    document.getElementById('clients-stat-weight').textContent = `${overallTotals.totalWeight.toFixed(2)} kg`;
    document.getElementById('clients-stat-cbm').textContent = `${overallTotals.totalCbm.toFixed(4)} CBM`;

    if (clientsHubMode === 'all') {
        listEl.className = 'clients-all-mode';
        const sorted = [...filteredShipments].sort((a, b) => {
            if (sortBy === 'weight') return Number(b.weight_kg || 0) - Number(a.weight_kg || 0);
            if (sortBy === 'cbm') return Number(b.cbm || 0) - Number(a.cbm || 0);
            return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
        });
        listEl.innerHTML = sorted.length
            ? sorted.map(buildHubShipmentCardHtml).join('')
            : '<div class="empty-msg">لا توجد شحنات مطابقة للبحث</div>';
        return;
    }

    // وضع التجميع حسب العميل
    listEl.className = 'clients-grid';
    const clientsArr = Array.from(map.values()).map(c => {
        const totals = calculateUniqueTotals(c.items);
        const latestTs = Math.max(...c.items.map(x => new Date(x.created_at || 0).getTime()));
        return {
            ...c,
            count: c.items.length,
            weight: totals.totalWeight,
            cbm: totals.totalCbm,
            latestTs,
            shelves: [...new Set(c.items.map(x => x.shelf_id).filter(Boolean))]
        };
    });

    clientsArr.sort((a, b) => {
        if (sortBy === 'weight') return b.weight - a.weight;
        if (sortBy === 'cbm') return b.cbm - a.cbm;
        if (sortBy === 'newest') return b.latestTs - a.latestTs;
        return b.count - a.count;
    });

    listEl.innerHTML = clientsArr.length ? '' : '<div class="empty-msg">لا يوجد عملاء مطابقون للبحث</div>';
    const canDeliver = hasPerm('deliver');

    clientsArr.forEach(c => {
        const card = document.createElement('div');
        card.className = 'client-dir-card';
        card.dataset.openClientKey = c.key;
        card.innerHTML = `
            <div class="shipment-top-row">
                <strong style="color:#1e40af;font-size:0.95rem;">${escHtml(c.name)}</strong>
                ${c.code ? `<span class="badge">${escHtml(c.code)}</span>` : ''}
            </div>
            <div class="shipment-specs">
                <span class="spec-chip">📦 ${c.count} طرد</span>
                <span class="spec-chip">⚖️ ${c.weight.toFixed(2)} kg</span>
                <span class="spec-chip">📐 ${c.cbm.toFixed(4)} CBM</span>
            </div>
            <div class="shipment-meta">الرفوف: ${c.shelves.join(' ، ')}</div>
            <div class="client-dir-card-actions">
                <button type="button" class="btn btn-primary" data-open-client-btn="${escHtml(c.key)}">📋 عرض الشحنات</button>
                <button type="button" class="btn btn-secondary" data-hub-locate-client="${escHtml(c.code || c.name)}">🗺️ 3D</button>
                ${canDeliver ? `<button type="button" class="btn btn-success" data-hub-deliver-client="${escHtml(c.key)}">✅ تسليم الكل</button>` : ''}
            </div>
        `;
        listEl.appendChild(card);
    });
};

replaceBtnAndBind('open-clients-btn', () => {
    if (!hasPerm('view_clients_dir')) {
        showToast('ليس لديك صلاحية فتح مركز العملاء والشحنات', 'error');
        return;
    }
    selectedHubClientKey = null;
    renderClientsDirectory();
    clientsModal.classList.remove('hidden');
});

clientsBackBtn?.addEventListener('click', () => {
    selectedHubClientKey = null;
    renderClientsDirectory();
});

clientsViewGroupedBtn?.addEventListener('click', () => {
    clientsHubMode = 'grouped';
    clientsViewGroupedBtn.classList.add('active');
    clientsViewAllBtn?.classList.remove('active');
    renderClientsDirectory();
});

clientsViewAllBtn?.addEventListener('click', () => {
    clientsHubMode = 'all';
    clientsViewAllBtn.classList.add('active');
    clientsViewGroupedBtn?.classList.remove('active');
    renderClientsDirectory();
});

// مستمع موحّد لجميع تفاعلات مركز العملاء والشحنات (القائمة + شاشة تفاصيل العميل)
clientsModal?.addEventListener('click', async (e) => {
    if (e.target.closest('button[data-copy-trk]') || e.target.closest('button[data-forensic-ship]') || e.target.closest('button[data-photo-id]')) {
        return;
    }

    const delOneBtn = e.target.closest('button[data-hub-deliver-one]');
    if (delOneBtn) {
        const item = shipments.find(s => s.id === delOneBtn.dataset.hubDeliverOne);
        if (item) await deliverShipmentsFromHub([item], item.client_name || item.pkg_code);
        return;
    }

    const delClientBtn = e.target.closest('button[data-hub-deliver-client]');
    if (delClientBtn) {
        e.stopPropagation();
        const key = delClientBtn.dataset.hubDeliverClient;
        const items = shipments.filter(s => getClientGroupKey(s) === key);
        if (items.length) await deliverShipmentsFromHub(items, items[0].client_name || key);
        return;
    }

    const jumpBtn = e.target.closest('button[data-hub-jump]');
    if (jumpBtn) {
        clientsModal.classList.add('hidden');
        searchInput.value = jumpBtn.dataset.hubTrk || '';
        searchInput.dispatchEvent(new Event('input'));
        focusOnShelf(jumpBtn.dataset.hubJump);
        openShelfDrawer(jumpBtn.dataset.hubJump);
        return;
    }

    const locClientBtn = e.target.closest('button[data-hub-locate-client]');
    if (locClientBtn) {
        e.stopPropagation();
        clientsModal.classList.add('hidden');
        searchInput.value = locClientBtn.dataset.hubLocateClient;
        searchInput.dispatchEvent(new Event('input'));
        return;
    }

    const waOneBtn = e.target.closest('button[data-hub-wa-one]');
    if (waOneBtn) {
        const item = shipments.find(s => s.id === waOneBtn.dataset.hubWaOne);
        if (item) copyWhatsAppMessage([item], item.client_name, item.client_code);
        return;
    }

    const waClientBtn = e.target.closest('button[data-hub-wa-client]');
    if (waClientBtn) {
        const key = waClientBtn.dataset.hubWaClient;
        const items = shipments.filter(s => getClientGroupKey(s) === key);
        if (items.length) copyWhatsAppMessage(items, items[0].client_name, items[0].client_code);
        return;
    }

    const openBtn = e.target.closest('button[data-open-client-btn]');
    if (openBtn) {
        e.stopPropagation();
        selectedHubClientKey = openBtn.dataset.openClientBtn;
        renderClientHubDetail(selectedHubClientKey);
        return;
    }

    const dirCard = e.target.closest('.client-dir-card[data-open-client-key]');
    if (dirCard) {
        selectedHubClientKey = dirCard.dataset.openClientKey;
        renderClientHubDetail(selectedHubClientKey);
    }
});

// ------------------------------------------
// 6. إصلاح زوايا الكاميرا لجميع المنظورات والغرف والممر (بدون دخول داخل الجدران أبداً)
// ------------------------------------------
function computeBoundsFromPoints(pts) {
    if (!pts.length) return null;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    pts.forEach(p => {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
    });
    return {
        minX, maxX, minZ, maxZ,
        cx: (minX + maxX) / 2,
        cz: (minZ + maxZ) / 2,
        spanX: Math.max(1, maxX - minX),
        spanZ: Math.max(1, maxZ - minZ)
    };
}

function getSafeRoomCameraPose(viewName) {
    const allPts = [];
    const room1Pts = [];
    const room2Pts = [];

    shelfRegistry.forEach((entry, shelfId) => {
        const pos = getShelfWorldPositionSafe(shelfId);
        if (!pos) return;
        allPts.push(pos);
        const rName = String(entry?.room || '');
        const firstLetter = String(shelfId || '').charAt(0).toUpperCase();
        if (rName.includes('الأولى') || rName.includes('1') || 'ABCDEFGQ'.includes(firstLetter)) {
            room1Pts.push(pos);
        } else {
            room2Pts.push(pos);
        }
    });

    if (typeof ZONE_NODES !== 'undefined' && ZONE_NODES) {
        Object.values(ZONE_NODES).forEach(n => {
            if (n && typeof n.x === 'number' && typeof n.z === 'number') {
                allPts.push({ x: n.x, z: n.z });
            }
        });
    }

    const allB = computeBoundsFromPoints(allPts) || { cx: 0, cz: 0, spanX: 16, spanZ: 14 };
    const r1B = computeBoundsFromPoints(room1Pts);
    const r2B = computeBoundsFromPoints(room2Pts);
    const node = (typeof ZONE_NODES !== 'undefined' && ZONE_NODES && ZONE_NODES[viewName]) ? ZONE_NODES[viewName] : null;

    if (viewName === 'overview') {
        const span = Math.max(allB.spanX, allB.spanZ, 12);
        return {
            pos: new THREE.Vector3(allB.cx + span * 0.08, Math.max(16.5, span * 0.92), allB.cz + Math.max(13.5, span * 0.82)),
            target: new THREE.Vector3(allB.cx, 0.4, allB.cz)
        };
    }

    if (viewName === 'room1') {
        const cx = r1B ? r1B.cx : (node?.x ?? 0);
        const cz = r1B ? r1B.cz : (node?.z ?? 0);
        const span = r1B ? Math.max(r1B.spanX, r1B.spanZ, 7.5) : 9;
        return {
            pos: new THREE.Vector3(cx + 0.6, Math.max(10.8, span * 1.05), cz + Math.max(7.4, span * 0.82)),
            target: new THREE.Vector3(cx, 1.0, cz)
        };
    }

    if (viewName === 'room2') {
        const cx = r2B ? r2B.cx : (node?.x ?? 0);
        const cz = r2B ? r2B.cz : (node?.z ?? 0);
        const span = r2B ? Math.max(r2B.spanX, r2B.spanZ, 7.5) : 9;
        return {
            pos: new THREE.Vector3(cx - 0.6, Math.max(10.8, span * 1.05), cz + Math.max(7.4, span * 0.82)),
            target: new THREE.Vector3(cx, 1.0, cz)
        };
    }

    // الممر (hallway) — كاميرا مرتفعة فوق مستوى الجدران بزاوية بانورامية نظيفة بدون أي اختراق للحائط
    if (viewName === 'hallway') {
        const hx = node ? node.x : allB.cx;
        const hz = node ? node.z : allB.cz;
        const r1n = ZONE_NODES?.room1;
        const r2n = ZONE_NODES?.room2;
        const horizontalHall = r1n && r2n && Math.abs(r2n.x - r1n.x) > Math.abs(r2n.z - r1n.z);
        return {
            pos: horizontalHall
                ? new THREE.Vector3(hx, 9.2, hz + 4.4)
                : new THREE.Vector3(hx + 3.6, 9.2, hz + 3.2),
            target: new THREE.Vector3(hx, 0.7, hz)
        };
    }

    // غرفة المنظومة (solarRoom)
    if (viewName === 'solarRoom') {
        const sx = node ? node.x : allB.cx;
        const sz = node ? node.z : allB.cz;
        return {
            pos: new THREE.Vector3(sx + 1.4, 8.4, sz + 3.8),
            target: new THREE.Vector3(sx, 0.8, sz)
        };
    }

    // الكول سنتر (callcenter)
    if (viewName === 'callcenter') {
        const cx = node ? node.x : allB.cx;
        const cz = node ? node.z : allB.cz;
        return {
            pos: new THREE.Vector3(cx - 1.4, 8.4, cz + 3.8),
            target: new THREE.Vector3(cx, 0.8, cz)
        };
    }

    return null;
}

// تطبيق الزوايا المضمونة فوق أي حركة كاميرا عند الضغط على أزرار التنقل في السلايد بار
document.addEventListener('click', (e) => {
    const navBtn = e.target.closest('.nav-btn[data-view]');
    if (!navBtn) return;
    const viewName = navBtn.dataset.view;
    const pose = getSafeRoomCameraPose(viewName);
    if (!pose) return;

    cameraAnim = {
        startPos: camera.position.clone(),
        endPos: pose.pos,
        startTarget: controls.target.clone(),
        endTarget: pose.target,
        progress: 0
    };
});

// ------------------------------------------
// 7. طباعة التحليلات والرسوم البيانية كـ PDF تنفيذي احترافي ومرتب جداً
// ------------------------------------------
document.getElementById('print-analytics-pdf-btn')?.addEventListener('click', () => {
    if (!currentUser?.is_admin) return;
    if (!window.Chart) {
        showToast('مكتبة الرسوم البيانية غير محمّلة', 'error');
        return;
    }

    const win = window.open('', '_blank');
    if (!win) {
        showToast('المتصفح حجب نافذة التقرير — اسمح بالنوافذ المنبثقة (Pop-ups) أولاً', 'error');
        return;
    }

    // تبديل مؤقت لألوان الطباعة النقية (لو كان الوضع الليلي مفعّلاً) لالتقاط صور رسوم بيانية فائقة الوضوح
    const wasDark = document.body.classList.contains('dark-mode');
    if (wasDark) {
        document.body.classList.remove('dark-mode');
        renderAnalyticsCharts();
    } else if (!analyticsCharts.daily) {
        renderAnalyticsCharts();
    }

    const captureChart = (canvasId) => {
        const src = document.getElementById(canvasId);
        if (!src) return '';
        const tmp = document.createElement('canvas');
        tmp.width = src.width || 600;
        tmp.height = src.height || 340;
        const ctx = tmp.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, tmp.width, tmp.height);
        ctx.drawImage(src, 0, 0, tmp.width, tmp.height);
        return tmp.toDataURL('image/png', 1.0);
    };

    const imgDaily = captureChart('chart-daily-flow');
    const imgShip = captureChart('chart-shipping-type');
    const imgRooms = captureChart('chart-rooms');
    const imgPack = captureChart('chart-packaging');

    // إعادة الوضع الليلي فوراً لو كان مفعّلاً
    if (wasDark) {
        document.body.classList.add('dark-mode');
        renderAnalyticsCharts();
    }

    const actTot = calculateUniqueTotals(shipments);
    const arcTot = calculateUniqueTotals(archive);
    const occupiedShelves = new Set(shipments.map(s => s.shelf_id).filter(Boolean)).size;
    const totalShelves = ALL_SHELVES.length || 49;
    const occupancyPct = ((occupiedShelves / totalShelves) * 100).toFixed(1);
    const agingCnt = shipments.filter(s => isAging(s.created_at)).length;
    const anomalyCnt = typeof detectShipmentAnomalies === 'function'
        ? shipments.filter(s => detectShipmentAnomalies(s).length > 0).length
        : 0;

    // أعلى 5 عملاء حالياً حسب الحجم/الوزن
    const clientMap = new Map();
    shipments.forEach(s => {
        const key = getClientGroupKey(s);
        if (!clientMap.has(key)) clientMap.set(key, { name: s.client_name || 'غير محدد', code: s.client_code || '-', items: [] });
        clientMap.get(key).items.push(s);
    });
    const topClients = Array.from(clientMap.values()).map(c => {
        const t = calculateUniqueTotals(c.items);
        return { name: c.name, code: c.code, count: c.items.length, weight: t.totalWeight, cbm: t.totalCbm };
    }).sort((a, b) => b.cbm - a.cbm || b.weight - a.weight).slice(0, 6);

    const topClientsRows = topClients.map((c, i) => `
        <tr>
            <td>${i + 1}</td>
            <td><strong>${escHtml(c.name)}</strong></td>
            <td>${escHtml(c.code)}</td>
            <td>${c.count}</td>
            <td>${c.weight.toFixed(2)} kg</td>
            <td>${c.cbm.toFixed(4)} CBM</td>
        </tr>
    `).join('');

    logAudit('تصدير / نسخ', { source: 'لوحة التحليلات', details: 'طباعة تقرير التحليلات والرسوم البيانية PDF' });

    const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<title>التقرير التحليلي التنفيذي — الوسام إكسبريس</title>
<style>
    @page { size: A4 landscape; margin: 9mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #0f172a; margin: 0; background: #ffffff; }
    .hero { background: linear-gradient(135deg, #0f172a, #1e3a8a, #2563eb); color: #fff; padding: 16px 22px; border-radius: 14px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
    .hero h1 { margin: 0 0 4px; font-size: 19px; }
    .hero p { margin: 0; font-size: 11.5px; opacity: 0.9; }
    .hero-meta { text-align: left; font-size: 11px; line-height: 1.6; background: rgba(255,255,255,0.12); padding: 7px 12px; border-radius: 10px; }
    .kpi-grid { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; margin-bottom: 12px; }
    .kpi { background: #f8fafc; border: 1px solid #cbd5e1; border-top: 4px solid #2563eb; border-radius: 10px; padding: 8px 10px; text-align: center; }
    .kpi.green { border-top-color: #16a34a; }
    .kpi.orange { border-top-color: #ea580c; }
    .kpi.red { border-top-color: #dc2626; }
    .kpi.purple { border-top-color: #7c3aed; }
    .kpi span { display: block; font-size: 10px; color: #64748b; font-weight: 700; margin-bottom: 3px; }
    .kpi strong { font-size: 14.5px; color: #0f172a; font-weight: 800; }
    .charts-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 12px; }
    .chart-box { border: 1px solid #cbd5e1; border-radius: 12px; padding: 10px 12px; background: #ffffff; text-align: center; page-break-inside: avoid; }
    .chart-box h3 { margin: 0 0 8px; font-size: 12.5px; color: #1e3a8a; border-bottom: 1px solid #e2e8f0; padding-bottom: 5px; }
    .chart-box img { max-width: 100%; max-height: 185px; object-fit: contain; }
    .summary-section { border: 1px solid #cbd5e1; border-radius: 12px; padding: 10px 14px; background: #f8fafc; page-break-inside: avoid; }
    .summary-section h3 { margin: 0 0 8px; font-size: 12.5px; color: #0f172a; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; background: #fff; }
    th { background: #1e3a8a; color: #fff; padding: 6px; text-align: center; }
    td { padding: 5px 6px; border: 1px solid #e2e8f0; text-align: center; }
    .footer { margin-top: 10px; font-size: 10px; color: #64748b; display: flex; justify-content: space-between; border-top: 1px solid #e2e8f0; padding-top: 6px; }
</style>
</head>
<body>
    <div class="hero">
        <div>
            <h1>📊 التقرير التحليلي التنفيذي للمخزن الذكي — الوسام إكسبريس</h1>
            <p>تحليل شامل لحركة الإدخال والتسليم، نسب الإشغال، وتوزيع الشحن والتغليف</p>
        </div>
        <div class="hero-meta">
            <div>تاريخ التقرير: ${escHtml(formatDateExact(new Date().toISOString()))}</div>
            <div>أُعدّ بواسطة: ${escHtml(currentUser?.display_name || 'المدير')}</div>
        </div>
    </div>

    <div class="kpi-grid">
        <div class="kpi"><span>طرود المخزن الحالي</span><strong>${shipments.length} طرد</strong></div>
        <div class="kpi orange"><span>إجمالي الوزن / الحجم</span><strong>${actTot.totalWeight.toFixed(1)} kg | ${actTot.totalCbm.toFixed(3)}</strong></div>
        <div class="kpi purple"><span>نسبة إشغال الرفوف</span><strong>${occupancyPct}% (${occupiedShelves}/${totalShelves})</strong></div>
        <div class="kpi green"><span>إجمالي المُسلّم (الأرشيف)</span><strong>${archive.length} طرد (${arcTot.totalWeight.toFixed(0)} kg)</strong></div>
        <div class="kpi"><span>العملاء النشطون حالياً</span><strong>${clientMap.size} عميل</strong></div>
        <div class="kpi red"><span>متأخرة / تناقضات</span><strong>${agingCnt} متأخر | ${anomalyCnt} تناقض</strong></div>
    </div>

    <div class="charts-grid">
        <div class="chart-box"><h3>حركة الإدخال والتسليم (آخر 7 أيام)</h3><img src="${imgDaily}" alt="daily"></div>
        <div class="chart-box"><h3>نسبة الشحن الجوي مقابل البحري</h3><img src="${imgShip}" alt="shipping"></div>
        <div class="chart-box"><h3>إشغال الرفوف والغرف (عدد الطرود)</h3><img src="${imgRooms}" alt="rooms"></div>
        <div class="chart-box"><h3>توزيع التغليف (كيس / كرتون / صغير / راجع)</h3><img src="${imgPack}" alt="packaging"></div>
    </div>

    <div class="summary-section">
        <h3>🏆 أبرز العملاء الموجودين حالياً في المخزن (مرتبون حسب الحجم CBM)</h3>
        <table>
            <thead><tr><th>#</th><th>اسم العميل</th><th>كود العميل</th><th>عدد الطرود</th><th>إجمالي الوزن</th><th>إجمالي الحجم</th></tr></thead>
            <tbody>${topClientsRows || '<tr><td colspan="6">لا توجد شحنات حالياً</td></tr>'}</tbody>
        </table>
    </div>

    <div class="footer">
        <span>نظام المخزن الذكي 3D — الوسام إكسبريس (تقرير رسمي معتمد)</span>
        <span>إجمالي السجلات المُوثّقة في Audit Log: ${auditLogs.length} حركة</span>
    </div>
    <script>setTimeout(() => window.print(), 450);<\/script>
</body>
</html>`;

    win.document.open();
    win.document.write(html);
    win.document.close();
});

// ------------------------------------------
// 8. تقسيم النسخ الاحتياطي: (1) الموجود بالمخزن فقط  +  (2) شامل لكل شيء
// ------------------------------------------
function buildShipmentsTableRowsHtml(list, includeDeliveredCol = false) {
    return list.map((s, idx) => `
        <tr style="background:${idx % 2 === 1 ? '#f8fafc' : '#fff'}">
            <td>${idx + 1}</td>
            <td><strong>${escHtml(s.shelf_id || '-')}</strong></td>
            <td dir="ltr">${escHtml(s.pkg_code || s.tracking_number)}</td>
            <td dir="ltr">${escHtml(s.tracking_number || '-')}</td>
            <td>${escHtml(s.client_name || '-')} ${s.client_code ? `<small>(${escHtml(s.client_code)})</small>` : ''}</td>
            <td>${Number(s.weight_kg || 0).toFixed(2)}</td>
            <td>${Number(s.cbm || 0).toFixed(4)}</td>
            <td>${escHtml(s.pkg_sequence || '1/1')}</td>
            <td>${escHtml(s.packaging_type || 'كيس')}</td>
            <td>${escHtml(s.shipping_type || '-')}</td>
            <td>${escHtml(formatDate(includeDeliveredCol ? s.delivered_at : s.created_at))}</td>
        </tr>
    `).join('');
}

// 1-أ) JSON للموجود بالمخزن فقط
document.getElementById('backup-active-json-btn')?.addEventListener('click', () => {
    const payload = {
        app: 'المخزن الذكي 3D — الوسام إكسبريس',
        backup_scope: 'active_warehouse_only',
        version: '3.0',
        exported_at: new Date().toISOString(),
        exported_by: currentUser?.display_name || 'Admin',
        counts: { active: shipments.length },
        shipments_active: shipments,
        shipments_all: shipments
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    downloadBlobFile(blob, `نسخة_المخزن_الحالي_فقط_${new Date().toISOString().slice(0, 10)}.json`);
    logAudit('تصدير / نسخ', { source: 'النسخ الاحتياطي', details: `تحميل نسخة احتياطية JSON للموجود بالمخزن فقط (${shipments.length} طرد)` });
    showToast(`تم تحميل نسخة المخزن الحالي فقط (${shipments.length} طرد)`, 'success');
});

// 1-ب) Excel للموجود بالمخزن فقط
document.getElementById('backup-active-excel-btn')?.addEventListener('click', async () => {
    if (!window.ExcelJS) { showToast('مكتبة ExcelJS غير محمّلة', 'error'); return; }
    const wb = new window.ExcelJS.Workbook();
    wb.creator = 'المخزن الذكي 3D — الوسام إكسبريس';
    const actTot = calculateUniqueTotals(shipments);

    addStyledExcelSheet(wb, {
        sheetName: 'الموجود بالمخزن فقط',
        title: 'نسخة احتياطية — الشحنات الموجودة بالمخزن فقط (الوسام إكسبريس)',
        subtitle: `تاريخ النسخة: ${formatDateExact(new Date().toISOString())} | الطرود: ${shipments.length} | الوزن: ${actTot.totalWeight.toFixed(2)} kg | الحجم: ${actTot.totalCbm.toFixed(4)} CBM`,
        columns: [
            { header: 'الطابق', key: 'shelf', width: 10 }, { header: 'رقم التتبع الرئيسي', key: 'trk', width: 25 },
            { header: 'رمز الطرد', key: 'pkg', width: 27 }, { header: 'كود العميل', key: 'cc', width: 13 },
            { header: 'اسم العميل', key: 'cn', width: 22 }, { header: 'الوزن (kg)', key: 'w', width: 12 },
            { header: 'الحجم (CBM)', key: 'c', width: 13 }, { header: 'التسلسل', key: 'sq', width: 10 },
            { header: 'التغليف', key: 'pk', width: 11 }, { header: 'نوع الشحن', key: 'sh', width: 14 },
            { header: 'نوع البضاعة', key: 'gd', width: 18 }, { header: 'مدة البقاء', key: 'ag', width: 13 },
            { header: 'تاريخ الإدخال', key: 'dt', width: 20 }, { header: 'ملاحظات', key: 'nt', width: 28 }
        ],
        rows: shipments.map(s => ({
            shelf: s.shelf_id, trk: s.tracking_number, pkg: s.pkg_code, cc: s.client_code || '-',
            cn: s.client_name || '-', w: Number(s.weight_kg || 0), c: Number(s.cbm || 0),
            sq: s.pkg_sequence || '1/1', pk: s.packaging_type || 'كيس', sh: s.shipping_type || '-',
            gd: s.goods_type || '-', ag: calcDaysInWarehouse(s.created_at),
            dt: formatDate(s.created_at), nt: s.notes || ''
        })),
        summaryRow: { shelf: 'الإجمالي', trk: `${shipments.length} طرد`, pkg: `${actTot.uniqueCount} شحنة فريدة`, w: Number(actTot.totalWeight.toFixed(2)), c: Number(actTot.totalCbm.toFixed(4)) }
    });

    const buffer = await wb.xlsx.writeBuffer();
    downloadBlobFile(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `نسخة_المخزن_الحالي_فقط_${new Date().toISOString().slice(0, 10)}.xlsx`);
    logAudit('تصدير / نسخ', { source: 'النسخ الاحتياطي', details: `تحميل Excel للموجود بالمخزن فقط (${shipments.length} طرد)` });
    showToast('تم تصدير Excel للموجود بالمخزن فقط بنجاح', 'success');
});

// 1-ج) PDF للموجود بالمخزن فقط
document.getElementById('backup-active-pdf-btn')?.addEventListener('click', () => {
    const win = window.open('', '_blank');
    if (!win) { showToast('اسمح بالنوافذ المنبثقة (Pop-ups) لطباعة التقرير', 'error'); return; }
    const actTot = calculateUniqueTotals(shipments);
    logAudit('تصدير / نسخ', { source: 'النسخ الاحتياطي', details: `إنشاء PDF للموجود بالمخزن فقط (${shipments.length} طرد)` });

    win.document.open();
    win.document.write(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>تقرير الموجود بالمخزن فقط — الوسام إكسبريس</title>
    <style>
        @page { size: A4 landscape; margin: 10mm; }
        * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
        body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #0f172a; margin: 0; padding: 12px; }
        .header { background: linear-gradient(135deg, #15803d, #16a34a); color: #fff; padding: 16px 22px; border-radius: 12px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
        .header h1 { margin: 0 0 4px; font-size: 19px; }
        .header p { margin: 0; font-size: 11.5px; opacity: 0.92; }
        .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 14px; }
        .kpi { background: #f8fafc; border: 1px solid #cbd5e1; border-right: 4px solid #16a34a; border-radius: 10px; padding: 9px 12px; }
        .kpi span { font-size: 10.5px; color: #64748b; display: block; }
        .kpi strong { font-size: 15px; color: #0f172a; }
        table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
        th { background: #166534; color: #fff; padding: 6px 5px; text-align: center; border: 1px solid #14532d; }
        td { padding: 5px; text-align: center; border: 1px solid #e2e8f0; word-break: break-word; }
    </style></head><body>
    <div class="header">
        <div><h1>📦 تقرير جرد الموجود بالمخزن فقط — الوسام إكسبريس</h1><p>الشحنات الفعلية على الرفوف الآن فقط — بواسطة: ${escHtml(currentUser?.display_name || 'المدير')}</p></div>
        <div style="text-align:left;font-size:11.5px;">${escHtml(formatDateExact(new Date().toISOString()))}</div>
    </div>
    <div class="kpis">
        <div class="kpi"><span>إجمالي الطرود الحالية</span><strong>${shipments.length} طرد</strong></div>
        <div class="kpi"><span>الشحنات الفريدة</span><strong>${actTot.uniqueCount} شحنة</strong></div>
        <div class="kpi"><span>إجمالي الوزن الحالي</span><strong>${actTot.totalWeight.toFixed(2)} kg</strong></div>
        <div class="kpi"><span>إجمالي الحجم الحالي</span><strong>${actTot.totalCbm.toFixed(4)} CBM</strong></div>
    </div>
    <table>
        <thead><tr><th>#</th><th>الطابق</th><th>رمز الطرد</th><th>رقم التتبع</th><th>العميل</th><th>الوزن</th><th>CBM</th><th>التسلسل</th><th>التغليف</th><th>الشحن</th><th>تاريخ الإدخال</th></tr></thead>
        <tbody>${buildShipmentsTableRowsHtml(shipments, false) || '<tr><td colspan="11">المخزن فارغ حالياً</td></tr>'}</tbody>
    </table>
    <script>setTimeout(() => window.print(), 450);<\/script></body></html>`);
    win.document.close();
});

// 2-أ) JSON شامل لكل شيء (المخزن + الأرشيف + سجل الحركات + الموظفين)
replaceBtnAndBind('backup-json-btn', () => {
    const safeUsers = (typeof allUsersList !== 'undefined' && Array.isArray(allUsersList))
        ? allUsersList.map(({ pin, ...u }) => u)
        : [];
    const payload = {
        app: 'المخزن الذكي 3D — الوسام إكسبريس',
        backup_scope: 'full_system_backup',
        version: '3.0',
        exported_at: new Date().toISOString(),
        exported_by: currentUser?.display_name || 'Admin',
        counts: { active: shipments.length, archive: archive.length, audit_logs: auditLogs.length, users: safeUsers.length },
        shipments_active: shipments,
        shipments_archive: archive,
        shipments_all: [...shipments, ...archive],
        audit_logs: auditLogs,
        users: safeUsers
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    downloadBlobFile(blob, `نسخة_شاملة_كامل_النظام_${new Date().toISOString().slice(0, 10)}.json`);
    logAudit('تصدير / نسخ', { source: 'النسخ الاحتياطي', details: `تحميل نسخة احتياطية شاملة JSON (المخزن: ${shipments.length} | الأرشيف: ${archive.length} | السجل: ${auditLogs.length})` });
    showToast('تم تحميل النسخة الاحتياطية الشاملة (JSON) لكل النظام بنجاح', 'success');
});

// 2-ب) PDF شامل احترافي (المخزن + الأرشيف + أحدث الحركات)
replaceBtnAndBind('backup-pdf-btn', () => {
    const win = window.open('', '_blank');
    if (!win) { showToast('اسمح بالنوافذ المنبثقة (Pop-ups) لطباعة التقرير', 'error'); return; }
    const actTot = calculateUniqueTotals(shipments);
    const arcTot = calculateUniqueTotals(archive);
    const auditPreviewRows = auditLogs.slice(0, 120).map((l, i) => {
        const m = extractAuditMeta(l);
        return `
            <tr style="background:${i % 2 === 1 ? '#f8fafc' : '#fff'}">
                <td>${i + 1}</td>
                <td><strong>${escHtml(l.action_type)}</strong></td>
                <td>${escHtml(m.actor)}</td>
                <td dir="ltr">${escHtml(l.pkg_code || l.tracking_number || '-')}</td>
                <td>${escHtml(l.client_name || '-')}</td>
                <td>${escHtml(l.from_shelf || '-')} ← ${escHtml(l.to_shelf || '-')}</td>
                <td>${escHtml(m.cleanDetails || '-')}</td>
                <td>${escHtml(formatDateExact(l.created_at))}</td>
            </tr>
        `;
    }).join('');

    logAudit('تصدير / نسخ', { source: 'النسخ الاحتياطي', details: 'إنشاء تقرير PDF شامل لكل النظام (المخزن + الأرشيف + السجل)' });

    win.document.open();
    win.document.write(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>التقرير الشامل لكامل النظام — الوسام إكسبريس</title>
    <style>
        @page { size: A4 landscape; margin: 10mm; }
        * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
        body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #0f172a; margin: 0; padding: 12px; }
        .header { background: linear-gradient(135deg, #1e3a8a, #2563eb); color: #fff; padding: 16px 22px; border-radius: 12px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px; }
        .header h1 { margin: 0 0 4px; font-size: 19px; }
        .header p { margin: 0; font-size: 11.5px; opacity: 0.9; }
        .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 14px; }
        .kpi { background: #f8fafc; border: 1px solid #cbd5e1; border-right: 4px solid #2563eb; border-radius: 10px; padding: 9px 12px; }
        .kpi span { font-size: 10.5px; color: #64748b; display: block; }
        .kpi strong { font-size: 14.5px; color: #0f172a; }
        h2 { font-size: 13.5px; color: #1e3a8a; border-bottom: 2px solid #cbd5e1; padding-bottom: 5px; margin: 16px 0 8px; page-break-after: avoid; }
        table { width: 100%; border-collapse: collapse; font-size: 10px; margin-bottom: 12px; }
        th { background: #1e40af; color: #fff; padding: 5px 4px; text-align: center; border: 1px solid #1e3a8a; }
        td { padding: 4.5px 4px; text-align: center; border: 1px solid #e2e8f0; word-break: break-word; }
        .pb { page-break-before: always; }
    </style></head><body>
    <div class="header">
        <div><h1>📑 النسخة الشاملة لكامل النظام — الوسام إكسبريس</h1><p>المخزن الحالي + أرشيف المُسلّمة + سجل الحركات — بواسطة: ${escHtml(currentUser?.display_name || 'المدير')}</p></div>
        <div style="text-align:left;font-size:11.5px;">${escHtml(formatDateExact(new Date().toISOString()))}</div>
    </div>
    <div class="kpis">
        <div class="kpi"><span>طرود المخزن الحالي</span><strong>${shipments.length} طرد (${actTot.totalWeight.toFixed(1)} kg)</strong></div>
        <div class="kpi"><span>حجم المخزن الحالي</span><strong>${actTot.totalCbm.toFixed(4)} CBM</strong></div>
        <div class="kpi"><span>أرشيف المُسلّمة</span><strong>${archive.length} طرد (${arcTot.totalWeight.toFixed(1)} kg)</strong></div>
        <div class="kpi"><span>إجمالي سجل الحركات</span><strong>${auditLogs.length} حركة موثّقة</strong></div>
    </div>

    <h2>1. الشحنات الموجودة حالياً في المخزن (${shipments.length} طرد)</h2>
    <table>
        <thead><tr><th>#</th><th>الطابق</th><th>رمز الطرد</th><th>رقم التتبع</th><th>العميل</th><th>الوزن</th><th>CBM</th><th>التسلسل</th><th>التغليف</th><th>الشحن</th><th>تاريخ الإدخال</th></tr></thead>
        <tbody>${buildShipmentsTableRowsHtml(shipments, false) || '<tr><td colspan="11">المخزن فارغ</td></tr>'}</tbody>
    </table>

    <h2 class="pb">2. أرشيف الشحنات المُسلّمة (${archive.length} طرد)</h2>
    <table>
        <thead><tr><th>#</th><th>الطابق السابق</th><th>رمز الطرد</th><th>رقم التتبع</th><th>العميل</th><th>الوزن</th><th>CBM</th><th>التسلسل</th><th>التغليف</th><th>الشحن</th><th>تاريخ التسليم</th></tr></thead>
        <tbody>${buildShipmentsTableRowsHtml(archive, true) || '<tr><td colspan="11">الأرشيف فارغ</td></tr>'}</tbody>
    </table>

    <h2 class="pb">3. أحدث سجل الحركات والتدقيق (آخر ${Math.min(120, auditLogs.length)} من ${auditLogs.length} حركة)</h2>
    <table>
        <thead><tr><th>#</th><th>الحركة</th><th>الموظف</th><th>الرمز / التتبع</th><th>العميل</th><th>الطابق</th><th>التفاصيل</th><th>الوقت الدقيق</th></tr></thead>
        <tbody>${auditPreviewRows || '<tr><td colspan="8">لا توجد حركات</td></tr>'}</tbody>
    </table>
    <script>setTimeout(() => window.print(), 500);<\/script></body></html>`);
    win.document.close();
});

// 3) ترقية الاستعادة لتدعم النسختين (المخزن فقط + الشاملة)
const _oldRestoreInput = document.getElementById('restore-json-input');
if (_oldRestoreInput) {
    const _freshRestore = _oldRestoreInput.cloneNode(true);
    _oldRestoreInput.replaceWith(_freshRestore);
    _freshRestore.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
            const data = JSON.parse(await file.text());
            const rows = Array.isArray(data.shipments_all) && data.shipments_all.length
                ? data.shipments_all
                : (Array.isArray(data.shipments_active) ? data.shipments_active : []);

            if (!rows.length) {
                showToast('الملف لا يحتوي على بيانات شحنات صالحة للاستعادة', 'error');
                e.target.value = '';
                return;
            }

            const scopeLabel = data.backup_scope === 'active_warehouse_only' ? 'نسخة المخزن الحالي فقط' : 'نسخة شاملة للنظام';
            const ok = await openCustomDialog({
                title: `تأكيد استعادة (${scopeLabel})`,
                message: `تم العثور على ${rows.length} شحنة في الملف. سيتم إضافة الشحنات غير الموجودة حالياً فقط بدون مسح أي سجل حالي. متابعة؟`,
                type: 'warning',
                confirmText: 'نعم، استعادة الآن',
                cancelText: 'إلغاء'
            });
            if (!ok) { e.target.value = ''; return; }

            const existingCodes = new Set([...shipments, ...archive].map(s => (s.pkg_code || '').toUpperCase()));
            const toInsert = rows
                .filter(r => r.pkg_code && !existingCodes.has(String(r.pkg_code).toUpperCase()))
                .map(({ id, ...rest }) => rest);

            if (!toInsert.length) {
                showToast('جميع الشحنات الموجودة في الملف مسجّلة بالفعل في قاعدة البيانات', 'warning');
                e.target.value = '';
                return;
            }

            let restored = 0;
            for (let i = 0; i < toInsert.length; i += 50) {
                const { error } = await supabaseClient.from('shipments').insert(toInsert.slice(i, i + 50));
                if (!error) restored += Math.min(50, toInsert.length - i);
            }

            await logAudit('استرجاع', {
                source: 'النسخ الاحتياطي',
                details: `استعادة ${scopeLabel} JSON (${restored} شحنة جديدة)`
            });
            await fetchAllData();
            showToast(`تمت استعادة ${restored} شحنة بنجاح!`, 'success');
        } catch (err) {
            showToast(`خطأ في قراءة الملف: ${err.message}`, 'error');
        }
        e.target.value = '';
    });
}

// ==========================================
// 20. وضع الطوارئ — الفحص الجنائي الشامل لجميع أماكن المستودع
//     (الرفوف + الراجعة وغير المعلومة + الأرشيف + سجل الحركات قبل/بعد
//      + الشحنات الفاشلة + الاستعلام المباشر من Supabase + كشف الأخطاء الإملائية
//      + إضاءة المسح على المجسم 3D + تقرير PDF ونسخ كامل)
// ==========================================

const emergencyModal = document.getElementById('emergency-modal');
const emgSirenIcon = document.getElementById('emg-siren-icon');
const emgSoundBtn = document.getElementById('emg-sound-btn');
const emgCopyReportBtn = document.getElementById('emg-copy-report-btn');
const emgPrintReportBtn = document.getElementById('emg-print-report-btn');
const emgSearchForm = document.getElementById('emg-search-form');
const emgQueryInput = document.getElementById('emg-query-input');
const emgStartBtn = document.getElementById('emg-start-btn');
const emgStopBtn = document.getElementById('emg-stop-btn');
const emgResetBtn = document.getElementById('emg-reset-btn');
const emgQuickHint = document.getElementById('emg-quick-hint');
const emgProgressPanel = document.getElementById('emg-progress-panel');
const emgRadarDot = document.getElementById('emg-radar-dot');
const emgStatusLabel = document.getElementById('emg-status-label');
const emgTimerEl = document.getElementById('emg-timer');
const emgPctText = document.getElementById('emg-pct-text');
const emgProgressBar = document.getElementById('emg-progress-bar');
const emgShelfMatrix = document.getElementById('emg-shelf-matrix');
const emgLiveLog = document.getElementById('emg-live-log');
const emgResultsPanel = document.getElementById('emg-results-panel');
const emgVerdictBanner = document.getElementById('emg-verdict-banner');
const emgSummaryKpis = document.getElementById('emg-summary-kpis');
const emgResultsSections = document.getElementById('emg-results-sections');

let emgSoundEnabled = localStorage.getItem('wh_emg_sound') !== '0';
let emgRunToken = 0;
let emgIsRunning = false;
let emgTimerInterval = null;
let emgScanStartTime = 0;
let emgSweepGroup = null;
let emgSweepBeacon = null;
let emgLastReportText = '';
let emgLastResultData = null;
let emgLastAuditHits = [];

function updateEmgSoundIcon() {
    if (!emgSoundBtn) return;
    emgSoundBtn.textContent = emgSoundEnabled ? '🔊' : '🔇';
    emgSoundBtn.title = emgSoundEnabled ? 'كتم صوت الفحص' : 'تفعيل صوت الفحص';
}
updateEmgSoundIcon();

emgSoundBtn?.addEventListener('click', () => {
    emgSoundEnabled = !emgSoundEnabled;
    localStorage.setItem('wh_emg_sound', emgSoundEnabled ? '1' : '0');
    updateEmgSoundIcon();
});

function playEmgTone(freq = 640, duration = 0.08, type = 'sine', gainVal = 0.05) {
    if (!emgSoundEnabled) return;
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        if (!window._emgAudioCtx) window._emgAudioCtx = new AudioCtx();
        const ctx = window._emgAudioCtx;
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        gain.gain.value = gainVal;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + duration);
    } catch (_) {}
}

// تطبيع النصوص والأرقام (الأرقام العربية/الفارسية + تشابه O/0 و I/1)
function emgNormalizeDigits(str) {
    return String(str ?? '')
        .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
        .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

function emgCleanCompact(str) {
    return emgNormalizeDigits(str).toUpperCase().replace(/[\s\-_\/\.]+/g, '');
}

function emgConfusableKey(str) {
    return emgCleanCompact(str)
        .replace(/[OQ]/g, '0')
        .replace(/[IL]/g, '1')
        .replace(/Z/g, '2')
        .replace(/S/g, '5')
        .replace(/B/g, '8');
}

function emgLevenshtein(a, b) {
    const m = a.length;
    const n = b.length;
    if (Math.abs(m - n) > 2) return 99;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
        }
    }
    return dp[m][n];
}

// فحص درجة التطابق لأي سجل شحنة (مباشر أو قريب/شبيه)
function emgEvaluateShipmentMatch(item, rawQuery, allowFuzzy) {
    if (!item || !rawQuery) return null;
    const qNorm = emgNormalizeDigits(rawQuery).trim().toLowerCase();
    const qCompact = emgCleanCompact(rawQuery);
    const qConf = emgConfusableKey(rawQuery);

    const trk = String(item.tracking_number || '');
    const pkg = String(item.pkg_code || '');
    const ccode = String(item.client_code || '');
    const cname = String(item.client_name || '');
    const notes = String(item.notes || '');
    const aiRaw = item.ai_raw_data && typeof item.ai_raw_data === 'object' ? JSON.stringify(item.ai_raw_data) : '';
    const caseNotesTxt = Array.isArray(item.case_notes)
        ? item.case_notes.map(n => `${n.text || ''} ${n.author || ''}`).join(' ')
        : '';

    const exactPairs = [
        { lbl: 'رقم التتبع الرئيسي', val: trk },
        { lbl: 'رمز الطرد (PKG)', val: pkg },
        { lbl: 'كود العميل', val: ccode },
        { lbl: 'اسم العميل', val: cname }
    ];

    for (const p of exactPairs) {
        if (!p.val) continue;
        if (emgNormalizeDigits(p.val).trim().toLowerCase() === qNorm) {
            return { type: 'exact', score: 100, reason: `تطابق تام في ${p.lbl}` };
        }
    }

    for (const p of exactPairs) {
        if (!p.val) continue;
        if (emgNormalizeDigits(p.val).toLowerCase().includes(qNorm) || (qCompact.length >= 3 && emgCleanCompact(p.val).includes(qCompact))) {
            return { type: 'exact', score: 92, reason: `تطابق جزئي في ${p.lbl}` };
        }
    }

    if (emgNormalizeDigits(notes).toLowerCase().includes(qNorm)) {
        return { type: 'exact', score: 86, reason: 'وُجد داخل الملاحظات' };
    }
    if (emgNormalizeDigits(caseNotesTxt).toLowerCase().includes(qNorm)) {
        return { type: 'exact', score: 86, reason: 'وُجد داخل سجل الملاحظات المتسلسل' };
    }
    if (aiRaw && emgNormalizeDigits(aiRaw).toLowerCase().includes(qNorm)) {
        return { type: 'exact', score: 85, reason: 'وُجد في قراءة الـ AI الأصلية (قبل التعديل)' };
    }

    if (!allowFuzzy || qCompact.length < 4) return null;

    // 1) تشابه الحروف والأرقام الملتبسة (0/O, 1/I/L, 5/S...)
    const codeFields = [
        { lbl: 'رقم التتبع', val: trk },
        { lbl: 'رمز الطرد (PKG)', val: pkg },
        { lbl: 'كود العميل', val: ccode }
    ];
    for (const f of codeFields) {
        if (!f.val) continue;
        const fConf = emgConfusableKey(f.val);
        if (fConf === qConf || (qConf.length >= 5 && fConf.includes(qConf))) {
            return { type: 'fuzzy', score: 78, reason: `تشابه أرقام/حروف (مثل 0/O أو 1/I) في ${f.lbl}` };
        }
    }

    // 2) فرق حرف أو حرفين (خطأ إملائي / مسح AI ناقص)
    for (const f of codeFields) {
        if (!f.val) continue;
        const fComp = emgCleanCompact(f.val);
        if (fComp.length < 4) continue;
        const dist = emgLevenshtein(qCompact, fComp);
        if (dist === 1) return { type: 'fuzzy', score: 74, reason: `فرق حرف/رقم واحد فقط عن ${f.lbl}` };
        if (dist === 2 && qCompact.length >= 7) return { type: 'fuzzy', score: 66, reason: `فرق حرفين/رقمين عن ${f.lbl}` };
    }

    // 3) تطابق آخر 5 أو 6 خانات من رقم تتبع طويل
    if (qCompact.length >= 5) {
        const tail = qCompact.slice(-Math.min(6, qCompact.length));
        for (const f of codeFields) {
            if (!f.val) continue;
            const fComp = emgCleanCompact(f.val);
            if (fComp.length >= 6 && fComp.endsWith(tail)) {
                return { type: 'fuzzy', score: 68, reason: `تطابق آخر خانات الرقم مع ${f.lbl}` };
            }
        }
    }

    return null;
}

// فحص سجل الحركات بعمق (بما في ذلك لقطات قبل/بعد والتغييرات)
function emgEvaluateAuditMatch(log, rawQuery, allowFuzzy) {
    if (!log || !rawQuery) return null;
    const qNorm = emgNormalizeDigits(rawQuery).trim().toLowerCase();
    const qCompact = emgCleanCompact(rawQuery);
    const m = extractAuditMeta(log);

    const directFields = [
        log.tracking_number, log.pkg_code, log.client_code, log.client_name,
        log.from_shelf, log.to_shelf, log.details, m.opId, m.actor
    ].filter(Boolean).join(' ');

    if (emgNormalizeDigits(directFields).toLowerCase().includes(qNorm)) {
        return { reason: 'تطابق في بيانات الحركة الأساسية' };
    }
    if (qCompact.length >= 4 && emgCleanCompact(directFields).includes(qCompact)) {
        return { reason: 'تطابق بعد تجاهل المسافات والشرطات' };
    }

    // البحث داخل اللقطات السابقة واللاحقة والـ diff
    const deepJson = JSON.stringify({ b: m.before, a: m.after, d: m.diff, s: m.snapshot, e: m.extra });
    if (emgNormalizeDigits(deepJson).toLowerCase().includes(qNorm)) {
        return { reason: 'وُجد في لقطة ما قبل/بعد التعديل (Snapshot/Diff)' };
    }
    if (allowFuzzy && qCompact.length >= 6) {
        const keyCodes = [log.tracking_number, log.pkg_code].filter(Boolean);
        for (const kc of keyCodes) {
            const dist = emgLevenshtein(qCompact, emgCleanCompact(kc));
            if (dist <= 1) return { reason: 'رقم قريب (فرق خانة واحدة) في سجل الحركات' };
        }
    }
    return null;
}

// مسح الألوان على المجسم 3D أثناء فحص الطوارئ
function emgClear3DSweep() {
    if (emgSweepGroup) {
        scene.remove(emgSweepGroup);
        emgSweepGroup = null;
    }
    emgSweepBeacon = null;
}

function emgInit3DSweep() {
    emgClear3DSweep();
    emgSweepGroup = new THREE.Group();
    emgSweepBeacon = new THREE.Mesh(
        new THREE.BoxGeometry(1.55, 0.72, 1.05),
        new THREE.MeshBasicMaterial({
            color: 0xf59e0b,
            transparent: true,
            opacity: 0.42,
            wireframe: false,
            depthWrite: false
        })
    );
    emgSweepBeacon.visible = false;
    emgSweepGroup.add(emgSweepBeacon);
    scene.add(emgSweepGroup);
}

function emgMove3DSweepToShelf(shelfId, isHit = false) {
    if (!emgSweepGroup || !emgSweepBeacon) return;
    const pos = getShelfWorldPositionSafe(shelfId);
    if (!pos) return;
    emgSweepBeacon.position.set(pos.x, pos.y + 0.15, pos.z);
    emgSweepBeacon.visible = true;
    if (isHit) {
        const hitMarker = new THREE.Mesh(
            new THREE.SphereGeometry(0.24, 14, 14),
            new THREE.MeshStandardMaterial({
                color: 0x22c55e, emissive: 0x16a34a, emissiveIntensity: 0.9
            })
        );
        hitMarker.position.set(pos.x, pos.y + 0.5, pos.z);
        emgSweepGroup.add(hitMarker);
    }
}

// دوال تحديث واجهة الفحص الحي
function emgAddLog(text, cls = '') {
    if (!emgLiveLog) return;
    const now = new Date();
    const stamp = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    const line = document.createElement('div');
    line.className = `emg-log-line ${cls}`;
    line.innerHTML = `<small>${stamp}</small><span>${escHtml(text)}</span>`;
    emgLiveLog.appendChild(line);
    emgLiveLog.scrollTop = emgLiveLog.scrollHeight;
}

function emgSetStage(stageKey, state, subText) {
    const card = document.querySelector(`.emg-stage-card[data-stage="${stageKey}"]`);
    if (!card) return;
    card.classList.remove('active', 'done-clear', 'done-hit');
    const ico = card.querySelector('.emg-stage-ico');
    const sm = card.querySelector('small');
    if (state === 'active') {
        card.classList.add('active');
        if (ico) ico.textContent = '🔄';
    } else if (state === 'hit') {
        card.classList.add('done-hit');
        if (ico) ico.textContent = '✅';
    } else if (state === 'clear') {
        card.classList.add('done-clear');
        if (ico) ico.textContent = '✓';
    } else {
        if (ico) ico.textContent = '⏳';
    }
    if (sm && subText !== undefined) sm.textContent = subText;
}

function emgSetProgress(pct, label) {
    const safePct = Math.max(0, Math.min(100, Math.round(pct)));
    if (emgProgressBar) emgProgressBar.style.width = `${safePct}%`;
    if (emgPctText) emgPctText.textContent = `${safePct}%`;
    if (label && emgStatusLabel) emgStatusLabel.textContent = label;
}

function emgStartTimer() {
    emgStopTimer();
    emgScanStartTime = Date.now();
    emgTimerInterval = setInterval(() => {
        const sec = Math.floor((Date.now() - emgScanStartTime) / 1000);
        const mm = String(Math.floor(sec / 60)).padStart(2, '0');
        const ss = String(sec % 60).padStart(2, '0');
        if (emgTimerEl) emgTimerEl.textContent = `${mm}:${ss}`;
    }, 250);
}

function emgStopTimer() {
    if (emgTimerInterval) {
        clearInterval(emgTimerInterval);
        emgTimerInterval = null;
    }
}

function emgBuildShelfMatrix() {
    if (!emgShelfMatrix) return;
    emgShelfMatrix.innerHTML = '';
    ALL_SHELVES.forEach(sh => {
        const tile = document.createElement('div');
        tile.className = 'emg-tile';
        tile.dataset.emgTile = sh;
        tile.textContent = sh;
        emgShelfMatrix.appendChild(tile);
    });
}

function emgResetUI() {
    emgRunToken++;
    emgIsRunning = false;
    emgStopTimer();
    emgClear3DSweep();
    emgSirenIcon?.classList.remove('scanning');
    emgRadarDot?.classList.remove('done-ok', 'done-miss');
    emgStartBtn?.classList.remove('hidden');
    emgStopBtn?.classList.add('hidden');
    emgResetBtn?.classList.add('hidden');
    emgCopyReportBtn?.classList.add('hidden');
    emgPrintReportBtn?.classList.add('hidden');
    emgProgressPanel?.classList.add('hidden');
    emgResultsPanel?.classList.add('hidden');
    emgQueryInput.disabled = false;
    emgQueryInput.focus();
}

function openEmergencyModal(prefill = '') {
    emergencyModal.classList.remove('hidden');
    const q = prefill || (searchInput?.value || '').trim();
    if (!emgIsRunning && q && !ALL_SHELVES.map(x => x.toLowerCase()).includes(q.toLowerCase())) {
        emgQueryInput.value = q;
        if (emgQuickHint) {
            emgQuickHint.textContent = `💡 تم نسخ عبارة البحث الحالية "${q}" تلقائياً — يمكنك تعديلها أو الضغط مباشرةً على بدء الفحص الشامل.`;
            emgQuickHint.classList.remove('hidden');
        }
    } else if (emgQuickHint) {
        emgQuickHint.classList.add('hidden');
    }
    if (!emgIsRunning) emgQueryInput.focus();
}

document.getElementById('open-emergency-btn')?.addEventListener('click', () => openEmergencyModal());
document.getElementById('header-emergency-btn')?.addEventListener('click', () => openEmergencyModal());

document.getElementById('close-emergency-modal')?.addEventListener('click', () => {
    emgRunToken++;
    emgIsRunning = false;
    emgStopTimer();
    emgClear3DSweep();
    emgSirenIcon?.classList.remove('scanning');
    emergencyModal.classList.add('hidden');
});

emgStopBtn?.addEventListener('click', () => {
    emgRunToken++;
    emgIsRunning = false;
    emgStopTimer();
    emgSirenIcon?.classList.remove('scanning');
    emgStartBtn?.classList.remove('hidden');
    emgStopBtn?.classList.add('hidden');
    emgResetBtn?.classList.remove('hidden');
    emgQueryInput.disabled = false;
    emgSetProgress(parseInt(emgPctText.textContent, 10) || 0, '⏹ تم إيقاف الفحص يدوياً قبل اكتماله.');
    emgAddLog('تم إيقاف الفحص بناءً على طلب المستخدم.', 'warn');
});

emgResetBtn?.addEventListener('click', () => emgResetUI());

// بناء بطاقة عرض نتيجة الشحنة داخل الطوارئ
function emgRenderShipmentCard(item, badgeLabel, badgeCls = 'badge-success', extraNote = '') {
    const isArch = item.status === 'delivered';
    const deliveredBy = isArch && typeof getDeliveredByActor === 'function' ? getDeliveredByActor(item) : null;
    const room = shelfRegistry.get(item.shelf_id)?.room || '-';
    const copyBtn = typeof buildCopyTrkBtnHtml === 'function' ? buildCopyTrkBtnHtml(item.tracking_number) : '';

    return `
        <div class="shipment-card ${isArch ? '' : 'search-match'}">
            <div class="shipment-top-row">
                <div class="shipment-code">${escHtml(item.pkg_code || item.tracking_number)}</div>
                <span class="${badgeCls}">${escHtml(badgeLabel)}</span>
                ${extraNote ? `<span class="emg-match-reason">${escHtml(extraNote)}</span>` : ''}
                ${copyBtn}
                <button type="button" class="btn-forensic" data-forensic-ship="${item.id}">🔍 التفاصيل الدقيقة</button>
            </div>
            <div class="shipment-client">${escHtml(item.client_name || 'بدون اسم')} ${item.client_code ? `(${escHtml(item.client_code)})` : ''}</div>
            <div class="shipment-specs">
                <span class="spec-chip" dir="ltr">تتبع: ${escHtml(item.tracking_number || '-')}</span>
                <span class="spec-chip">${isArch ? `كان في طابق: ${escHtml(item.shelf_id || '-')}` : `الطابق: ${escHtml(item.shelf_id || '-')} (${escHtml(room)})`}</span>
                <span class="spec-chip">${Number(item.weight_kg || 0)} kg</span>
                <span class="spec-chip">${Number(item.cbm || 0)} CBM</span>
                <span class="spec-chip">طرد ${escHtml(item.pkg_sequence || '1/1')}</span>
                <span class="spec-chip">${escHtml(item.packaging_type || 'كيس')}</span>
                ${deliveredBy ? `<span class="badge-actor">👤 سُلّمت بواسطة: ${escHtml(deliveredBy)}</span>` : ''}
            </div>
            ${item.notes ? `<div class="shipment-meta">ملاحظة: ${escHtml(item.notes)}</div>` : ''}
            <div class="shipment-meta">تاريخ الإدخال: ${formatDateExact(item.created_at)}${isArch ? ` | تاريخ التسليم: ${formatDateExact(item.delivered_at)}` : ''}</div>
            <div class="shipment-actions">
                ${!isArch && item.shelf_id ? `<button type="button" class="btn btn-primary" data-emg-jump-shelf="${escHtml(item.shelf_id)}" data-emg-jump-trk="${escHtml(item.pkg_code || item.tracking_number)}">📍 فتح الطابق وتحديدها 3D</button>` : ''}
                ${isArch ? `<button type="button" class="btn btn-secondary" data-emg-open-archive="${escHtml(item.pkg_code || item.tracking_number)}">📁 عرض في الأرشيف</button>` : ''}
                <button type="button" class="btn btn-whatsapp" data-emg-wa="${item.id}">واتساب</button>
            </div>
        </div>
    `;
}

// تشغيل بروتوكول الفحص الشامل
async function runEmergencyDeepScan(rawQuery) {
    const query = String(rawQuery || '').trim();
    if (!query) return;

    const myToken = ++emgRunToken;
    const isAlive = () => myToken === emgRunToken;

    const allowFuzzy = document.getElementById('emg-opt-fuzzy')?.checked !== false;
    const useLiveDb = document.getElementById('emg-opt-livedb')?.checked !== false;
    const use3dSweep = document.getElementById('emg-opt-3dsweep')?.checked !== false;
    const speedMode = document.getElementById('emg-scan-speed')?.value || 'normal';

    const timing = speedMode === 'fast'
        ? { shelf: 26, stage: 300, step: 150 }
        : speedMode === 'deep'
            ? { shelf: 140, stage: 950, step: 500 }
            : { shelf: 78, stage: 620, step: 320 };

    emgIsRunning = true;
    emgQueryInput.disabled = true;
    emgStartBtn?.classList.add('hidden');
    emgStopBtn?.classList.remove('hidden');
    emgResetBtn?.classList.add('hidden');
    emgCopyReportBtn?.classList.add('hidden');
    emgPrintReportBtn?.classList.add('hidden');
    emgResultsPanel?.classList.add('hidden');
    emgProgressPanel?.classList.remove('hidden');
    emgSirenIcon?.classList.add('scanning');
    emgRadarDot?.classList.remove('done-ok', 'done-miss');
    emgLiveLog.innerHTML = '';

    // تصفير المراحل والعدّادات
    ['shelves', 'special', 'archive', 'audit', 'failed', 'livedb'].forEach(k => emgSetStage(k, 'wait', 'بانتظار البدء'));
    document.getElementById('emg-cnt-shelves').textContent = `0 / ${ALL_SHELVES.length}`;
    document.getElementById('emg-cnt-archive').textContent = '0';
    document.getElementById('emg-cnt-audit').textContent = '0';
    document.getElementById('emg-cnt-failed').textContent = '0';
    document.getElementById('emg-cnt-livedb').textContent = useLiveDb ? '...' : 'متخطّى';
    document.getElementById('emg-cnt-found').textContent = '0';

    emgBuildShelfMatrix();
    if (use3dSweep) emgInit3DSweep();
    emgStartTimer();
    playEmgTone(520, 0.1, 'triangle', 0.06);

    emgAddLog(`بدء وضع الطوارئ للبحث العميق عن: "${query}" (السرعة: ${speedMode === 'deep' ? 'معمّق' : speedMode === 'fast' ? 'سريع' : 'طبيعي دقيق'})`);
    emgSetProgress(3, 'جاري تهيئة خريطة المستودع وقواعد البيانات...');
    await sleep(timing.step);
    if (!isAlive()) return;

    const activeExact = [];
    const specialExact = []; // راجع أو غير معلوم
    const archiveExact = [];
    const auditHits = [];
    const failedHits = [];
    const liveDbExtra = [];
    const fuzzyHits = []; // { item, sourceLabel, reason, score }
    const seenExactIds = new Set();
    const seenFuzzyIds = new Set();

    const updateFoundCounter = () => {
        const total = activeExact.length + specialExact.length + archiveExact.length + auditHits.length + failedHits.length + liveDbExtra.length + fuzzyHits.length;
        document.getElementById('emg-cnt-found').textContent = String(total);
    };

    // ─── المرحلة 1: مسح جميع الرفوف والطوابق واحداً تلو الآخر ───
    emgSetStage('shelves', 'active', `جاري فحص ${ALL_SHELVES.length} طابقاً...`);
    for (let i = 0; i < ALL_SHELVES.length; i++) {
        if (!isAlive()) return;
        const sh = ALL_SHELVES[i];
        const tile = emgShelfMatrix.querySelector(`[data-emg-tile="${sh}"]`);
        if (tile) tile.classList.add('scanning');
        if (use3dSweep) emgMove3DSweepToShelf(sh, false);

        const shelfItems = shipments.filter(s => s.shelf_id === sh);
        let shelfExactFound = 0;
        let shelfFuzzyFound = 0;

        shelfItems.forEach(item => {
            const match = emgEvaluateShipmentMatch(item, query, allowFuzzy);
            if (!match) return;
            if (match.type === 'exact') {
                if (!seenExactIds.has(item.id)) {
                    seenExactIds.add(item.id);
                    activeExact.push({ item, match });
                    shelfExactFound++;
                }
            } else if (!seenExactIds.has(item.id) && !seenFuzzyIds.has(item.id)) {
                seenFuzzyIds.add(item.id);
                fuzzyHits.push({ item, sourceLabel: `موجودة بالمخزن (طابق ${sh})`, reason: match.reason, score: match.score });
                shelfFuzzyFound++;
            }
        });

        emgSetProgress(5 + ((i + 1) / ALL_SHELVES.length) * 35, `جاري فحص الطابق ${sh} (${i + 1} من ${ALL_SHELVES.length}) — ${shelfItems.length} طرد...`);
        document.getElementById('emg-cnt-shelves').textContent = `${i + 1} / ${ALL_SHELVES.length}`;

        await sleep(timing.shelf);
        if (!isAlive()) return;

        if (tile) {
            tile.classList.remove('scanning');
            if (shelfExactFound > 0) {
                tile.classList.add('hit');
                tile.title = `وُجدت ${shelfExactFound} نتيجة مطابقة في ${sh}`;
                if (use3dSweep) emgMove3DSweepToShelf(sh, true);
                emgAddLog(`🎯 تم العثور على ${shelfExactFound} تطابق مباشر في الطابق ${sh}!`, 'hit');
                playEmgTone(880, 0.12, 'triangle', 0.06);
            } else if (shelfFuzzyFound > 0) {
                tile.classList.add('fuzzy-hit');
                tile.title = `نتائج شبيهة (${shelfFuzzyFound}) في ${sh}`;
                emgAddLog(`⚠️ عُثر على ${shelfFuzzyFound} نتيجة شبيهة في الطابق ${sh}.`, 'warn');
            } else {
                tile.classList.add('clear');
            }
        }
        updateFoundCounter();
    }
    emgSetStage('shelves', activeExact.length ? 'hit' : 'clear', activeExact.length ? `عُثر على ${activeExact.length} طرد` : `خالٍ (${ALL_SHELVES.length} طابق)`);

    // ─── المرحلة 2: فحص خاص للطرود الراجعة وغير المعلومة ───
    emgSetStage('special', 'active', 'جاري تدقيق الراجعة وغير المعلومة...');
    emgSetProgress(44, 'جاري التدقيق الخاص في قسم الطرود الراجعة وغير المعلومة...');
    const specialPool = shipments.filter(s =>
        s.packaging_type === 'راجع' ||
        (s.notes && (s.notes.includes('راجع') || s.notes.includes('غير معلوم'))) ||
        String(s.tracking_number || '').startsWith('UNKNOWN-') ||
        String(s.tracking_number || '').startsWith('RETURN-')
    );
    await sleep(timing.stage);
    if (!isAlive()) return;

    specialPool.forEach(item => {
        const match = emgEvaluateShipmentMatch(item, query, allowFuzzy);
        if (match && match.type === 'exact') {
            specialExact.push({ item, match });
        }
    });
    if (specialExact.length) {
        emgAddLog(`↩️ عُثر على ${specialExact.length} طرد ضمن الراجعة أو غير المعلومة!`, 'hit');
        playEmgTone(780, 0.1, 'triangle', 0.05);
    } else {
        emgAddLog(`✓ تم فحص ${specialPool.length} طرد راجع/غير معلوم — لا توجد مطابقة.`);
    }
    emgSetStage('special', specialExact.length ? 'hit' : 'clear', specialExact.length ? `عُثر على ${specialExact.length}` : `خالٍ (${specialPool.length})`);
    updateFoundCounter();

    // ─── المرحلة 3: فحص أرشيف المُسلّمة بالكامل ───
    emgSetStage('archive', 'active', `جاري فحص ${archive.length} طرد مُسلّم...`);
    emgSetProgress(55, `جاري البحث العميق في أرشيف المُسلّمة (${archive.length} طرد)...`);
    await sleep(timing.stage);
    if (!isAlive()) return;

    let archChecked = 0;
    for (const item of archive) {
        archChecked++;
        const match = emgEvaluateShipmentMatch(item, query, allowFuzzy);
        if (match) {
            if (match.type === 'exact') {
                seenExactIds.add(item.id);
                archiveExact.push({ item, match });
            } else if (!seenFuzzyIds.has(item.id)) {
                seenFuzzyIds.add(item.id);
                fuzzyHits.push({ item, sourceLabel: `أرشيف المُسلّمة (كان في ${item.shelf_id || '-'})`, reason: match.reason, score: match.score });
            }
        }
    }
    document.getElementById('emg-cnt-archive').textContent = String(archChecked);
    if (archiveExact.length) {
        emgAddLog(`📁 تم العثور على ${archiveExact.length} طرد داخل أرشيف المُسلّمة!`, 'hit');
        playEmgTone(920, 0.12, 'sine', 0.06);
    } else {
        emgAddLog(`✓ تم فحص ${archChecked} سجل في الأرشيف — لا توجد مطابقة مباشرة.`);
    }
    emgSetStage('archive', archiveExact.length ? 'hit' : 'clear', archiveExact.length ? `مُسلّمة (${archiveExact.length})` : `خالٍ (${archChecked})`);
    updateFoundCounter();

    // ─── المرحلة 4: فحص سجل الحركات الشامل (شاملاً قبل/بعد والمحذوفة) ───
    emgSetStage('audit', 'active', `جاري تدقيق ${auditLogs.length} حركة...`);
    emgSetProgress(69, `جاري فحص سجل الحركات ولقطات (قبل ← بعد) في ${auditLogs.length} حركة...`);
    await sleep(timing.stage);
    if (!isAlive()) return;

    auditLogs.forEach(log => {
        const hit = emgEvaluateAuditMatch(log, query, allowFuzzy);
        if (hit) auditHits.push({ log, reason: hit.reason });
    });
    document.getElementById('emg-cnt-audit').textContent = String(auditLogs.length);
    if (auditHits.length) {
        emgAddLog(`📜 عُثر على ${auditHits.length} أثر/حركة في سجل الحركات (Audit Log)!`, 'hit');
        playEmgTone(740, 0.09, 'sine', 0.05);
    } else {
        emgAddLog(`✓ تم تدقيق ${auditLogs.length} حركة في السجل المحلي — لا توجد آثار.`);
    }
    emgSetStage('audit', auditHits.length ? 'hit' : 'clear', auditHits.length ? `عُثر على ${auditHits.length} أثر` : `خالٍ (${auditLogs.length})`);
    updateFoundCounter();

    // ─── المرحلة 5: فحص قائمة الشحنات الفاشلة المحلية (IndexedDB) ───
    emgSetStage('failed', 'active', `جاري فحص ${failedQueue.length} صورة فاشلة...`);
    emgSetProgress(81, `جاري فحص قائمة الشحنات الفاشلة (${failedQueue.length} صورة)...`);
    await sleep(timing.stage);
    if (!isAlive()) return;

    const qLow = emgNormalizeDigits(query).toLowerCase();
    failedQueue.forEach(f => {
        const blobTxt = [
            f.fileName, f.shelfId, f.reason,
            f.partial?.tracking_number, f.partial?.pkg_code,
            f.partial?.client_code, f.partial?.client_name
        ].filter(Boolean).join(' ');
        if (emgNormalizeDigits(blobTxt).toLowerCase().includes(qLow)) {
            failedHits.push(f);
        }
    });
    document.getElementById('emg-cnt-failed').textContent = String(failedQueue.length);
    if (failedHits.length) {
        emgAddLog(`❗ عُثر على ${failedHits.length} صورة مطابقة داخل الشحنات الفاشلة!`, 'warn');
    } else {
        emgAddLog(`✓ تم فحص ${failedQueue.length} عنصر في الشحنات الفاشلة — لا يوجد تطابق.`);
    }
    emgSetStage('failed', failedHits.length ? 'hit' : 'clear', failedHits.length ? `عُثر على ${failedHits.length}` : `خالٍ (${failedQueue.length})`);
    updateFoundCounter();

    // ─── المرحلة 6: الاستعلام المباشر من خادم Supabase + التحقق من السجلات القديمة ───
    const serverAuditExtra = [];
    if (useLiveDb) {
        emgSetStage('livedb', 'active', 'استعلام حي من Supabase...');
        emgSetProgress(92, 'جاري الاستعلام المباشر من قاعدة بيانات Supabase (بما فيها السجلات الأقدم من الذاكرة)...');
        await sleep(timing.step);
        if (!isAlive()) return;

        const safeQ = emgNormalizeDigits(query).replace(/[,()%*\\'"]/g, '').trim();
        let dbStateLabel = 'متطابق';
        if (safeQ.length >= 2) {
            try {
                const [shipRes, audRes] = await Promise.all([
                    supabaseClient
                        .from('shipments')
                        .select('*')
                        .or(`tracking_number.ilike.%${safeQ}%,pkg_code.ilike.%${safeQ}%,client_code.ilike.%${safeQ}%,client_name.ilike.%${safeQ}%,notes.ilike.%${safeQ}%`)
                        .limit(50),
                    supabaseClient
                        .from('audit_logs')
                        .select('*')
                        .or(`tracking_number.ilike.%${safeQ}%,pkg_code.ilike.%${safeQ}%,client_code.ilike.%${safeQ}%,client_name.ilike.%${safeQ}%,details.ilike.%${safeQ}%`)
                        .order('created_at', { ascending: false })
                        .limit(50)
                ]);

                if (shipRes.data && shipRes.data.length) {
                    shipRes.data.forEach(row => {
                        if (!seenExactIds.has(row.id)) {
                            seenExactIds.add(row.id);
                            liveDbExtra.push(row);
                        }
                    });
                }
                const localLogIds = new Set(auditHits.map(h => h.log.id));
                if (audRes.data && audRes.data.length) {
                    audRes.data.forEach(row => {
                        if (!localLogIds.has(row.id)) {
                            serverAuditExtra.push(row);
                            auditHits.push({ log: row, reason: 'اكتُشفت مباشرة من أرشيف السيرفر (أقدم من الذاكرة المحلية)' });
                        }
                    });
                }

                dbStateLabel = (liveDbExtra.length || serverAuditExtra.length)
                    ? `+${liveDbExtra.length + serverAuditExtra.length} جديد`
                    : 'متزامن ✓';
                document.getElementById('emg-cnt-livedb').textContent = dbStateLabel;
                emgAddLog(
                    (liveDbExtra.length || serverAuditExtra.length)
                        ? `🗄️ اكتشف الاستعلام المباشر ${liveDbExtra.length} شحنة و ${serverAuditExtra.length} حركة إضافية على السيرفر!`
                        : '✓ الاستعلام المباشر من Supabase اكتمل — الذاكرة متزامنة تماماً.',
                    (liveDbExtra.length || serverAuditExtra.length) ? 'hit' : ''
                );
            } catch (err) {
                document.getElementById('emg-cnt-livedb').textContent = 'خطأ شبكة';
                emgAddLog(`⚠️ تعذر إكمال الاستعلام المباشر من السيرفر: ${err.message || err}`, 'err');
            }
        } else {
            document.getElementById('emg-cnt-livedb').textContent = 'قصير جداً';
            emgAddLog('تم تخطي الاستعلام النصي الواسع على السيرفر لقِصر عبارة البحث.', 'warn');
        }
        emgSetStage('livedb', (liveDbExtra.length || serverAuditExtra.length || fuzzyHits.length) ? 'hit' : 'clear',
            (liveDbExtra.length || fuzzyHits.length) ? `${liveDbExtra.length} سيرفر | ${fuzzyHits.length} شبيه` : 'اكتمل ✓');
    } else {
        emgSetStage('livedb', 'clear', allowFuzzy ? `شبيهات: ${fuzzyHits.length}` : 'متخطّى');
    }

    if (!isAlive()) return;
    emgStopTimer();
    emgIsRunning = false;
    emgSirenIcon?.classList.remove('scanning');
    emgStartBtn?.classList.remove('hidden');
    emgStopBtn?.classList.add('hidden');
    emgResetBtn?.classList.remove('hidden');
    emgQueryInput.disabled = false;
    updateFoundCounter();

    const elapsedSec = ((Date.now() - emgScanStartTime) / 1000).toFixed(1);
    const hasExactFound = activeExact.length > 0 || archiveExact.length > 0 || liveDbExtra.length > 0;
    const hasAnyTrace = hasExactFound || auditHits.length > 0 || failedHits.length > 0 || fuzzyHits.length > 0;

    emgRadarDot?.classList.add(hasAnyTrace ? 'done-ok' : 'done-miss');
    emgSetProgress(100, hasExactFound
        ? `✅ اكتمل الفحص الشامل خلال ${elapsedSec} ثانية — تم العثور على الشحنة!`
        : hasAnyTrace
            ? `⚠️ اكتمل الفحص خلال ${elapsedSec} ثانية — عُثر على آثار أو نتائج قريبة.`
            : `❌ اكتمل الفحص خلال ${elapsedSec} ثانية — لم يُعثر على أي أثر في النظام.`);

    if (hasExactFound) {
        playEmgTone(784, 0.1, 'triangle', 0.06);
        setTimeout(() => playEmgTone(1046, 0.18, 'triangle', 0.06), 120);
    } else if (hasAnyTrace) {
        playEmgTone(580, 0.14, 'triangle', 0.05);
    } else {
        playEmgTone(300, 0.18, 'sawtooth', 0.04);
        setTimeout(() => playEmgTone(240, 0.24, 'sawtooth', 0.04), 190);
    }

    // بناء وترتيب النتائج النهائية
    emgLastAuditHits = auditHits.map(x => x.log);
    fuzzyHits.sort((a, b) => b.score - a.score);

    let verdictCls = 'missing';
    let verdictTitle = '❌ لم يتم العثور على أي أثر لهذه الشحنة داخل النظام';
    let verdictDesc = `تم مسح جميع الطوابق (${ALL_SHELVES.length})، قسم الراجعة وغير المعلومة، أرشيف المُسلّمة (${archive.length})، سجل الحركات (${auditLogs.length})، والشحنات الفاشلة (${failedQueue.length}) بدون أي تطابق. تحقق من صحة رقم التتبع أو قد تكون الشحنة لم تُدخل للنظام أصلاً.`;

    if (activeExact.length > 0) {
        const shelvesList = [...new Set(activeExact.map(x => x.item.shelf_id))];
        verdictCls = 'found';
        verdictTitle = `🎯 تم العثور على الشحنة فعلياً داخل المستودع! (${activeExact.length} طرد)`;
        verdictDesc = `موجودة حالياً على الطوابق: ${shelvesList.join(' ، ')}${archiveExact.length ? ` (وتوجد أيضاً ${archiveExact.length} قطعة مسلّمة في الأرشيف)` : ''}.`;
    } else if (archiveExact.length > 0) {
        verdictCls = 'found';
        verdictTitle = `📁 الشحنة ليست على الرفوف لأنها مُسلّمة بالفعل! (${archiveExact.length} طرد في الأرشيف)`;
        verdictDesc = `آخر تسليم مسجّل بتاريخ: ${formatDateExact(archiveExact[0].item.delivered_at)} — كانت في طابق: ${archiveExact[0].item.shelf_id || '-'}.`;
    } else if (liveDbExtra.length > 0) {
        verdictCls = 'found';
        verdictTitle = `🗄️ تم العثور على ${liveDbExtra.length} سجل مباشر على سيرفر Supabase!`;
        verdictDesc = 'كانت خارج الذاكرة المحلية الحالية — يمكنك تحديث البيانات من قاعدة البيانات لعرضها في مكانها.';
    } else if (auditHits.length > 0 || failedHits.length > 0 || fuzzyHits.length > 0) {
        verdictCls = 'partial';
        verdictTitle = '⚠️ لم تُوجد مطابقة تامة حالياً — لكن عُثر على آثار أو نتائج قريبة!';
        verdictDesc = `راجع الأقسام بالأسفل: ${auditHits.length} حركة في السجل (ربما حُذفت أو عُدّل رقمها)، ${failedHits.length} عنصر في الفاشلة، و ${fuzzyHits.length} شحنة قريبة/شبيهة.`;
    }

    emgVerdictBanner.className = `emg-verdict-banner ${verdictCls}`;
    emgVerdictBanner.innerHTML = `<h3>${escHtml(verdictTitle)}</h3><p>${escHtml(verdictDesc)}</p>`;

    emgSummaryKpis.innerHTML = `
        <div class="emg-kpi-box ${activeExact.length ? 'has-hit' : ''}"><span>على الرفوف الآن</span><strong>${activeExact.length}</strong></div>
        <div class="emg-kpi-box ${specialExact.length ? 'has-warn' : ''}"><span>راجع / غير معلوم</span><strong>${specialExact.length}</strong></div>
        <div class="emg-kpi-box ${archiveExact.length ? 'has-hit' : ''}"><span>أرشيف المُسلّمة</span><strong>${archiveExact.length}</strong></div>
        <div class="emg-kpi-box ${auditHits.length ? 'has-warn' : ''}"><span>سجل الحركات</span><strong>${auditHits.length}</strong></div>
        <div class="emg-kpi-box ${failedHits.length ? 'has-warn' : ''}"><span>الشحنات الفاشلة</span><strong>${failedHits.length}</strong></div>
        <div class="emg-kpi-box ${fuzzyHits.length ? 'has-warn' : ''}"><span>شبيهات (إملائية)</span><strong>${fuzzyHits.length}</strong></div>
    `;

    const sectionsHtml = [];

    // 1. الرفوف النشطة
    sectionsHtml.push(`
        <div class="emg-section-box">
            <div class="emg-section-head"><h4>📦 1. الشحنات الموجودة حالياً على الرفوف (${activeExact.length})</h4></div>
            ${activeExact.length
                ? `<div class="shipments-list">${activeExact.map(x => emgRenderShipmentCard(x.item, 'موجودة بالمخزن', 'badge-success', x.match.reason)).join('')}</div>`
                : '<div class="emg-empty-note">لا توجد مطابقة مباشرة على أي رف من الرفوف الحالية.</div>'}
        </div>
    `);

    // 2. إضافات السيرفر المباشر (إن وُجدت)
    if (liveDbExtra.length > 0) {
        sectionsHtml.push(`
            <div class="emg-section-box" style="border-right:4px solid #2563eb;">
                <div class="emg-section-head"><h4>🗄️ اكتُشفت مباشرة على سيرفر Supabase (${liveDbExtra.length})</h4></div>
                <div class="shipments-list">${liveDbExtra.map(item => emgRenderShipmentCard(item, item.status === 'delivered' ? 'أرشيف (سيرفر)' : 'مخزن (سيرفر)', 'badge-warning', 'استعلام حي من القاعدة')).join('')}</div>
            </div>
        `);
    }

    // 3. راجع أو غير معلوم
    if (specialExact.length > 0) {
        sectionsHtml.push(`
            <div class="emg-section-box" style="border-right:4px solid #d97706;">
                <div class="emg-section-head"><h4>↩️ 2. تنبيه: ضمن قسم الراجعة أو غير المعلومة (${specialExact.length})</h4></div>
                <div class="shipments-list">${specialExact.map(x => emgRenderShipmentCard(x.item, 'راجع / غير معلوم', 'badge-returned', x.match.reason)).join('')}</div>
            </div>
        `);
    }

    // 4. أرشيف المُسلّمة
    sectionsHtml.push(`
        <div class="emg-section-box">
            <div class="emg-section-head"><h4>📁 3. أرشيف الشحنات المُسلّمة (${archiveExact.length})</h4></div>
            ${archiveExact.length
                ? `<div class="shipments-list">${archiveExact.map(x => emgRenderShipmentCard(x.item, 'مُسلّمة (الأرشيف)', 'badge', x.match.reason)).join('')}</div>`
                : '<div class="emg-empty-note">لا توجد مطابقة داخل أرشيف الشحنات المُسلّمة.</div>'}
        </div>
    `);

    // 5. سجل الحركات الشامل
    sectionsHtml.push(`
        <div class="emg-section-box">
            <div class="emg-section-head"><h4>📜 4. آثار الشحنة في سجل الحركات الشامل (${auditHits.length})</h4></div>
            ${auditHits.length
                ? `<div class="audit-list">${auditHits.map((h, idx) => {
                    const log = h.log;
                    const m = extractAuditMeta(log);
                    return `
                        <div class="audit-item">
                            <div class="audit-info">
                                <div style="display:flex;flex-wrap:wrap;align-items:center;gap:5px;">
                                    <span class="audit-tag tag-${log.action_type}">${escHtml(log.action_type)}</span>
                                    <span class="badge-actor">👤 ${escHtml(m.actor)}</span>
                                    <span class="emg-match-reason">${escHtml(h.reason)}</span>
                                    <strong>${escHtml(log.pkg_code || log.tracking_number || '-')}</strong>
                                </div>
                                <div class="audit-meta-chips">
                                    ${log.from_shelf ? `<span class="spec-chip">من: ${escHtml(log.from_shelf)}</span>` : ''}
                                    ${log.to_shelf ? `<span class="spec-chip">إلى: ${escHtml(log.to_shelf)}</span>` : ''}
                                    <span class="spec-chip">${escHtml(m.source)}</span>
                                </div>
                                <div class="shipment-meta">${escHtml(m.cleanDetails || '-')}</div>
                            </div>
                            <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;">
                                <div class="audit-time">${formatDateExact(log.created_at)}</div>
                                <button type="button" class="btn-forensic" data-emg-log="${idx}">🔍 التفاصيل الدقيقة</button>
                            </div>
                        </div>
                    `;
                }).join('')}</div>`
                : '<div class="emg-empty-note">لا توجد أي حركات مسجّلة تخص هذا الرقم في سجل الحركات.</div>'}
        </div>
    `);

    // 6. الشحنات الفاشلة المحلية
    sectionsHtml.push(`
        <div class="emg-section-box">
            <div class="emg-section-head">
                <h4>❗ 5. قائمة الشحنات الفاشلة (${failedHits.length})</h4>
                ${failedHits.length ? '<button type="button" class="btn btn-warning" data-emg-open-failed="1">فتح قائمة الفاشلة</button>' : ''}
            </div>
            ${failedHits.length
                ? `<div class="failed-list">${failedHits.map(f => `
                    <div class="failed-card">
                        ${f.previewUrl ? `<img src="${f.previewUrl}" class="failed-thumb" alt="failed">` : '<div class="failed-thumb" style="display:flex;align-items:center;justify-content:center;color:#94a3b8;">صورة</div>'}
                        <div class="failed-info">
                            <strong>${escHtml(f.fileName || 'صورة ستيكر')} — طابق مقترح: ${escHtml(f.shelfId || '-')}</strong>
                            <div class="failed-reason">${escHtml(f.reason || 'فشل تحليل/حفظ')}</div>
                            <div class="shipment-meta">تتبع مقروء جزئياً: ${escHtml(f.partial?.tracking_number || '-')} | عميل: ${escHtml(f.partial?.client_name || '-')}</div>
                        </div>
                    </div>`).join('')}</div>`
                : '<div class="emg-empty-note">لا توجد صور مطابقة في قائمة الشحنات الفاشلة على هذا الجهاز.</div>'}
        </div>
    `);

    // 7. النتائج القريبة والشبيهة (Fuzzy)
    if (allowFuzzy) {
        sectionsHtml.push(`
            <div class="emg-section-box">
                <div class="emg-section-head"><h4>🔎 6. تطابقات قريبة وشبيهة / أخطاء إملائية محتملة (${fuzzyHits.length})</h4></div>
                ${fuzzyHits.length
                    ? `<div class="shipments-list">${fuzzyHits.map(x => emgRenderShipmentCard(x.item, x.sourceLabel, 'badge-warning', x.reason)).join('')}</div>`
                    : '<div class="emg-empty-note">لم تُكتشف أرقام أو رموز شبيهة قريبة من عبارة البحث.</div>'}
            </div>
        `);
    }

    emgResultsSections.innerHTML = sectionsHtml.join('');
    emgResultsPanel.classList.remove('hidden');
    emgCopyReportBtn?.classList.remove('hidden');
    emgPrintReportBtn?.classList.remove('hidden');

    // تجهيز النص الكامل للنسخ والتقرير الرسمي
    emgLastResultData = {
        query, elapsedSec, verdictTitle, verdictDesc,
        activeExact, specialExact, archiveExact, auditHits, failedHits, liveDbExtra, fuzzyHits
    };
    emgLastReportText = [
        `=== تقرير فحص وضع الطوارئ — الوسام إكسبريس ===`,
        `العبارة المفحوصة: ${query}`,
        `تاريخ الفحص: ${formatDateExact(new Date().toISOString())} | المدة: ${elapsedSec} ثانية`,
        `الفاحص: ${currentUser?.display_name || 'النظام'}`,
        `النتيجة: ${verdictTitle}`,
        `${verdictDesc}`,
        `-------------------------------------------`,
        `• على الرفوف الحالية: ${activeExact.length}`,
        `• راجع / غير معلوم: ${specialExact.length}`,
        `• أرشيف المُسلّمة: ${archiveExact.length}`,
        `• سجل الحركات: ${auditHits.length}`,
        `• الشحنات الفاشلة: ${failedHits.length}`,
        `• إضافات السيرفر المباشر: ${liveDbExtra.length}`,
        `• نتائج قريبة/شبيهة: ${fuzzyHits.length}`,
        ...(activeExact.length ? ['', '--- تفاصيل الرفوف الحالية ---', ...activeExact.map(x => `- ${x.item.pkg_code || x.item.tracking_number} | طابق ${x.item.shelf_id} | ${x.item.client_name || '-'}`)] : []),
        ...(archiveExact.length ? ['', '--- تفاصيل الأرشيف ---', ...archiveExact.map(x => `- ${x.item.pkg_code || x.item.tracking_number} | سُلّمت: ${formatDateExact(x.item.delivered_at)} | كانت في ${x.item.shelf_id || '-'}`)] : []),
        ...(auditHits.length ? ['', '--- أحدث آثار سجل الحركات ---', ...auditHits.slice(0, 15).map(h => `- [${formatDateExact(h.log.created_at)}] ${h.log.action_type} — ${extractAuditMeta(h.log).actor}: ${extractAuditMeta(h.log).cleanDetails}`)] : [])
    ].join('\n');

    // توثيق عملية الطوارئ نفسها في سجل الحركات
    logAudit('فحص طوارئ', {
        tracking_number: query,
        source: 'وضع الطوارئ (فحص شامل)',
        details: `فحص طوارئ عن "${query}" (${elapsedSec} ث) — الرفوف: ${activeExact.length} | الأرشيف: ${archiveExact.length} | السجل: ${auditHits.length} | الفاشلة: ${failedHits.length} | شبيهات: ${fuzzyHits.length}`,
        extra: {
            query, elapsed_sec: Number(elapsedSec),
            counts: {
                active: activeExact.length, special: specialExact.length, archive: archiveExact.length,
                audit: auditHits.length, failed: failedHits.length, live_db_extra: liveDbExtra.length, fuzzy: fuzzyHits.length
            }
        }
    });
}

emgSearchForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    runEmergencyDeepScan(emgQueryInput.value);
});

// تفاعلات النقر داخل نتائج الطوارئ وخريطة الرفوف
emergencyModal?.addEventListener('click', (e) => {
    if (e.target === emergencyModal) {
        emgRunToken++;
        emgIsRunning = false;
        emgStopTimer();
        emgClear3DSweep();
        emgSirenIcon?.classList.remove('scanning');
        emergencyModal.classList.add('hidden');
        return;
    }

    const tile = e.target.closest('.emg-tile.hit, .emg-tile.fuzzy-hit');
    if (tile) {
        const sh = tile.dataset.emgTile;
        if (sh) {
            focusOnShelf(sh);
            openShelfDrawer(sh);
        }
        return;
    }

    const jumpBtn = e.target.closest('button[data-emg-jump-shelf]');
    if (jumpBtn) {
        emergencyModal.classList.add('hidden');
        emgClear3DSweep();
        searchInput.value = jumpBtn.dataset.emgJumpTrk || '';
        searchInput.dispatchEvent(new Event('input'));
        focusOnShelf(jumpBtn.dataset.emgJumpShelf);
        openShelfDrawer(jumpBtn.dataset.emgJumpShelf);
        return;
    }

    const archBtn = e.target.closest('button[data-emg-open-archive]');
    if (archBtn) {
        emergencyModal.classList.add('hidden');
        emgClear3DSweep();
        archiveSearchInput.value = archBtn.dataset.emgOpenArchive || '';
        renderArchiveList();
        archiveModal.classList.remove('hidden');
        return;
    }

    const logBtn = e.target.closest('button[data-emg-log]');
    if (logBtn) {
        const log = emgLastAuditHits[Number(logBtn.dataset.emgLog)];
        if (log) openAuditLogForensic(log);
        return;
    }

    const waBtn = e.target.closest('button[data-emg-wa]');
    if (waBtn) {
        const id = waBtn.dataset.emgWa;
        const item = shipments.find(s => s.id === id) || archive.find(a => a.id === id);
        if (item) copyWhatsAppMessage([item], item.client_name, item.client_code);
        return;
    }

    const failBtn = e.target.closest('button[data-emg-open-failed]');
    if (failBtn) {
        emergencyModal.classList.add('hidden');
        emgClear3DSweep();
        document.getElementById('open-failed-btn')?.click();
    }
});

// نسخ التقرير الكامل وطباعته PDF رسمي
emgCopyReportBtn?.addEventListener('click', async () => {
    if (!emgLastReportText) return;
    const ok = await copyTextReliable(emgLastReportText);
    if (ok) showToast('تم نسخ تقرير فحص الطوارئ الكامل!', 'success');
});

emgPrintReportBtn?.addEventListener('click', () => {
    if (!emgLastResultData) return;
    const d = emgLastResultData;
    const win = window.open('', '_blank');
    if (!win) { showToast('اسمح بالنوافذ المنبثقة (Pop-ups) لطباعة التقرير', 'error'); return; }

    const activeRows = d.activeExact.map((x, i) => `<tr><td>${i + 1}</td><td>${escHtml(x.item.shelf_id)}</td><td dir="ltr">${escHtml(x.item.pkg_code || x.item.tracking_number)}</td><td>${escHtml(x.item.client_name || '-')}</td><td>${Number(x.item.weight_kg || 0)} kg</td><td>${escHtml(formatDateExact(x.item.created_at))}</td></tr>`).join('');
    const archRows = d.archiveExact.map((x, i) => `<tr><td>${i + 1}</td><td>${escHtml(x.item.shelf_id)}</td><td dir="ltr">${escHtml(x.item.pkg_code || x.item.tracking_number)}</td><td>${escHtml(x.item.client_name || '-')}</td><td>${escHtml(formatDateExact(x.item.delivered_at))}</td><td>${escHtml(getDeliveredByActor(x.item) || '-')}</td></tr>`).join('');
    const audRows = d.auditHits.slice(0, 80).map((h, i) => {
        const m = extractAuditMeta(h.log);
        return `<tr><td>${i + 1}</td><td>${escHtml(h.log.action_type)}</td><td>${escHtml(m.actor)}</td><td>${escHtml(h.log.from_shelf || '-')} ← ${escHtml(h.log.to_shelf || '-')}</td><td>${escHtml(m.cleanDetails || '-')}</td><td>${escHtml(formatDateExact(h.log.created_at))}</td></tr>`;
    }).join('');

    win.document.open();
    win.document.write(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><title>تقرير فحص الطوارئ — ${escHtml(d.query)}</title>
    <style>
        @page { size: A4 landscape; margin: 10mm; }
        * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
        body { font-family: 'Segoe UI', Tahoma, Arial, sans-serif; color: #0f172a; margin: 0; padding: 14px; }
        .hdr { background: linear-gradient(135deg, #991b1b, #dc2626); color: #fff; padding: 14px 20px; border-radius: 12px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
        .hdr h1 { margin: 0 0 4px; font-size: 18px; }
        .verdict { background: #f8fafc; border: 1.5px solid #cbd5e1; border-right: 5px solid #dc2626; padding: 10px 14px; border-radius: 10px; margin-bottom: 12px; }
        .kpis { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px; margin-bottom: 12px; }
        .kpi { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 7px; text-align: center; font-size: 11px; }
        .kpi strong { display: block; font-size: 16px; margin-top: 2px; }
        h3 { font-size: 13px; color: #1e3a8a; border-bottom: 1.5px solid #cbd5e1; padding-bottom: 4px; margin: 12px 0 6px; }
        table { width: 100%; border-collapse: collapse; font-size: 10.5px; margin-bottom: 8px; }
        th { background: #1e293b; color: #fff; padding: 5px; }
        td { border: 1px solid #e2e8f0; padding: 5px; text-align: center; }
    </style></head><body>
    <div class="hdr">
        <div><h1>🚨 تقرير الفحص الجنائي (وضع الطوارئ) — الوسام إكسبريس</h1><div>العبارة المفحوصة: <strong dir="ltr">${escHtml(d.query)}</strong> | المدة: ${d.elapsedSec} ثانية</div></div>
        <div style="text-align:left;font-size:11px;">التاريخ: ${escHtml(formatDateExact(new Date().toISOString()))}<br>الفاحص: ${escHtml(currentUser?.display_name || 'المدير')}</div>
    </div>
    <div class="verdict"><strong>${escHtml(d.verdictTitle)}</strong><div>${escHtml(d.verdictDesc)}</div></div>
    <div class="kpis">
        <div class="kpi">الرفوف الحالية<strong>${d.activeExact.length}</strong></div>
        <div class="kpi">راجع/غير معلوم<strong>${d.specialExact.length}</strong></div>
        <div class="kpi">الأرشيف<strong>${d.archiveExact.length}</strong></div>
        <div class="kpi">سجل الحركات<strong>${d.auditHits.length}</strong></div>
        <div class="kpi">الفاشلة<strong>${d.failedHits.length}</strong></div>
        <div class="kpi">شبيهات<strong>${d.fuzzyHits.length}</strong></div>
    </div>
    <h3>1. نتائج الرفوف الحالية (${d.activeExact.length})</h3>
    <table><thead><tr><th>#</th><th>الطابق</th><th>الرمز</th><th>العميل</th><th>الوزن</th><th>تاريخ الإدخال</th></tr></thead><tbody>${activeRows || '<tr><td colspan="6">لا توجد نتائج</td></tr>'}</tbody></table>
    <h3>2. نتائج أرشيف المُسلّمة (${d.archiveExact.length})</h3>
    <table><thead><tr><th>#</th><th>الطابق السابق</th><th>الرمز</th><th>العميل</th><th>تاريخ التسليم</th><th>بواسطة</th></tr></thead><tbody>${archRows || '<tr><td colspan="6">لا توجد نتائج</td></tr>'}</tbody></table>
    <h3>3. آثار الشحنة في سجل الحركات (${d.auditHits.length})</h3>
    <table><thead><tr><th>#</th><th>الحركة</th><th>الموظف</th><th>المسار</th><th>التفاصيل</th><th>الوقت الدقيق</th></tr></thead><tbody>${audRows || '<tr><td colspan="6">لا توجد آثار</td></tr>'}</tbody></table>
    <script>setTimeout(() => window.print(), 450);<\/script></body></html>`);
    win.document.close();
});

// إغلاق وضع الطوارئ بزر Esc (باحترام أولوية النوافذ الأعلى مثل التفاصيل الدقيقة)
window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (emergencyModal.classList.contains('hidden')) return;
    if (typeof dialogModal !== 'undefined' && !dialogModal.classList.contains('hidden')) return;
    if (typeof photoViewerModal !== 'undefined' && !photoViewerModal.classList.contains('hidden')) return;
    if (typeof forensicModal !== 'undefined' && !forensicModal.classList.contains('hidden')) return;
    emgRunToken++;
    emgIsRunning = false;
    emgStopTimer();
    emgClear3DSweep();
    emgSirenIcon?.classList.remove('scanning');
    emergencyModal.classList.add('hidden');
});

// ==========================================
// 20-B. تصحيح وحماية وضع الطوارئ ضد التعلّق أو التوقف الصامت
//       (try/catch شامل + فحص 3D آمن + مهلة زمنية لـ Supabase + إصلاح عرض الرقم)
// ==========================================
function emgSafeSleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function emgWithTimeout(promise, ms = 8000) {
    return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('انتهت مهلة الاتصال بالسيرفر (8 ثوانٍ)')), ms))
    ]);
}

function emgSafeShelfPos(shelfId) {
    try {
        if (typeof getShelfWorldPositionSafe === 'function') {
            const p = getShelfWorldPositionSafe(shelfId);
            if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
                return new THREE.Vector3(p.x, Number.isFinite(p.y) ? p.y : 1.0, p.z);
            }
        }
        const entry = typeof shelfRegistry !== 'undefined' ? shelfRegistry.get(shelfId) : null;
        if (!entry) return null;
        const v = new THREE.Vector3();
        if (entry.mesh && typeof entry.mesh.getWorldPosition === 'function') {
            entry.mesh.getWorldPosition(v);
            if (Number.isFinite(v.x) && Number.isFinite(v.z)) return v;
        }
        if (entry.group && typeof entry.group.getWorldPosition === 'function') {
            entry.group.getWorldPosition(v);
            if (Number.isFinite(v.x) && Number.isFinite(v.z)) return v;
        }
        const raw = entry.position || entry.pos || entry.worldPos || entry;
        if (Number.isFinite(raw?.x) && Number.isFinite(raw?.z)) {
            return new THREE.Vector3(raw.x, Number.isFinite(raw.y) ? raw.y : 1.0, raw.z);
        }
    } catch (_) {}
    return null;
}

function emgSafeMove3DSweep(shelfId, isHit = false) {
    try {
        if (!emgSweepGroup || !emgSweepBeacon) return;
        const pos = emgSafeShelfPos(shelfId);
        if (!pos) return;
        emgSweepBeacon.position.set(pos.x, pos.y + 0.15, pos.z);
        emgSweepBeacon.visible = true;
        if (isHit) {
            const hitMarker = new THREE.Mesh(
                new THREE.SphereGeometry(0.24, 14, 14),
                new THREE.MeshStandardMaterial({
                    color: 0x22c55e, emissive: 0x16a34a, emissiveIntensity: 0.9
                })
            );
            hitMarker.position.set(pos.x, pos.y + 0.5, pos.z);
            emgSweepGroup.add(hitMarker);
        }
    } catch (_) {}
}

function emgSafeAddLogHtml(htmlMsg, cls = '') {
    if (!emgLiveLog) return;
    const now = new Date();
    const stamp = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    const line = document.createElement('div');
    line.className = `emg-log-line ${cls}`;
    line.innerHTML = `<small>${stamp}</small><span>${htmlMsg}</span>`;
    emgLiveLog.appendChild(line);
    emgLiveLog.scrollTop = emgLiveLog.scrollHeight;
}

function emgRestoreIdleControls() {
    emgStopTimer();
    emgIsRunning = false;
    emgSirenIcon?.classList.remove('scanning');
    emgStartBtn?.classList.remove('hidden');
    emgStopBtn?.classList.add('hidden');
    emgResetBtn?.classList.remove('hidden');
    if (emgQueryInput) emgQueryInput.disabled = false;
}

async function runEmergencyDeepScanSafe(rawQuery) {
    const query = String(rawQuery || '').trim();
    if (!query) return;

    const myToken = ++emgRunToken;
    const isAlive = () => myToken === emgRunToken;

    try {
        const shelvesArr = Array.isArray(ALL_SHELVES) && ALL_SHELVES.length ? ALL_SHELVES : [];
        if (!shelvesArr.length) {
            showToast('قائمة الرفوف غير جاهزة بعد — انتظر ثانية وحاول مجدداً', 'error');
            return;
        }

        const allowFuzzy = document.getElementById('emg-opt-fuzzy')?.checked !== false;
        const useLiveDb = document.getElementById('emg-opt-livedb')?.checked !== false;
        let use3dSweep = document.getElementById('emg-opt-3dsweep')?.checked !== false;
        const speedMode = document.getElementById('emg-scan-speed')?.value || 'normal';

        const timing = speedMode === 'fast'
            ? { shelf: 26, stage: 280, step: 140 }
            : speedMode === 'deep'
                ? { shelf: 130, stage: 900, step: 450 }
                : { shelf: 70, stage: 550, step: 280 };

        emgIsRunning = true;
        if (emgQueryInput) emgQueryInput.disabled = true;
        emgStartBtn?.classList.add('hidden');
        emgStopBtn?.classList.remove('hidden');
        emgResetBtn?.classList.add('hidden');
        emgCopyReportBtn?.classList.add('hidden');
        emgPrintReportBtn?.classList.add('hidden');
        emgResultsPanel?.classList.add('hidden');
        emgProgressPanel?.classList.remove('hidden');
        emgSirenIcon?.classList.add('scanning');
        emgRadarDot?.classList.remove('done-ok', 'done-miss');
        if (emgLiveLog) emgLiveLog.innerHTML = '';

        ['shelves', 'special', 'archive', 'audit', 'failed', 'livedb'].forEach(k => emgSetStage(k, 'wait', 'بانتظار البدء'));
        const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = String(val); };

        setTxt('emg-cnt-shelves', `0 / ${shelvesArr.length}`);
        setTxt('emg-cnt-archive', '0');
        setTxt('emg-cnt-audit', '0');
        setTxt('emg-cnt-failed', '0');
        setTxt('emg-cnt-livedb', useLiveDb ? '...' : 'متخطّى');
        setTxt('emg-cnt-found', '0');

        emgBuildShelfMatrix();
        if (use3dSweep) {
            try { emgInit3DSweep(); } catch (_) { use3dSweep = false; }
        }
        emgStartTimer();
        playEmgTone(520, 0.1, 'triangle', 0.06);

        emgSafeAddLogHtml(`بدء وضع الطوارئ للبحث العميق عن: "<bdi dir="ltr">${escHtml(query)}</bdi>" (السرعة: ${speedMode === 'deep' ? 'معمّق' : speedMode === 'fast' ? 'سريع' : 'طبيعي دقيق'})`);
        emgSetProgress(3, 'جاري تهيئة خريطة المستودع وقواعد البيانات...');
        await emgSafeSleep(timing.step);
        if (!isAlive()) return;

        const safeShipments = Array.isArray(shipments) ? shipments : [];
        const safeArchive = Array.isArray(archive) ? archive : [];
        const safeAudit = Array.isArray(auditLogs) ? auditLogs : [];
        const safeFailed = Array.isArray(failedQueue) ? failedQueue : [];

        const activeExact = [];
        const specialExact = [];
        const archiveExact = [];
        const auditHits = [];
        const failedHits = [];
        const liveDbExtra = [];
        const fuzzyHits = [];
        const seenExactIds = new Set();
        const seenFuzzyIds = new Set();

        const updateFoundCounter = () => {
            const total = activeExact.length + specialExact.length + archiveExact.length + auditHits.length + failedHits.length + liveDbExtra.length + fuzzyHits.length;
            setTxt('emg-cnt-found', total);
        };

        // ─── المرحلة 1: مسح جميع الرفوف والطوابق ───
        emgSetStage('shelves', 'active', `جاري فحص ${shelvesArr.length} طابقاً...`);
        for (let i = 0; i < shelvesArr.length; i++) {
            if (!isAlive()) return;
            const sh = shelvesArr[i];
            const tile = emgShelfMatrix?.querySelector(`[data-emg-tile="${sh}"]`);
            if (tile) tile.classList.add('scanning');
            if (use3dSweep) emgSafeMove3DSweep(sh, false);

            const shelfItems = safeShipments.filter(s => s && s.shelf_id === sh);
            let shelfExactFound = 0;
            let shelfFuzzyFound = 0;

            for (const item of shelfItems) {
                try {
                    const match = emgEvaluateShipmentMatch(item, query, allowFuzzy);
                    if (!match) continue;
                    if (match.type === 'exact') {
                        if (!seenExactIds.has(item.id)) {
                            seenExactIds.add(item.id);
                            activeExact.push({ item, match });
                            shelfExactFound++;
                        }
                    } else if (!seenExactIds.has(item.id) && !seenFuzzyIds.has(item.id)) {
                        seenFuzzyIds.add(item.id);
                        fuzzyHits.push({ item, sourceLabel: `موجودة بالمخزن (طابق ${sh})`, reason: match.reason, score: match.score });
                        shelfFuzzyFound++;
                    }
                } catch (itemErr) {
                    emgAddLog(`تخطّي سجل غير قياسي في الطابق ${sh}: ${itemErr.message || itemErr}`, 'warn');
                }
            }

            emgSetProgress(5 + ((i + 1) / shelvesArr.length) * 35, `جاري فحص الطابق ${sh} (${i + 1} من ${shelvesArr.length}) — ${shelfItems.length} طرد...`);
            setTxt('emg-cnt-shelves', `${i + 1} / ${shelvesArr.length}`);

            await emgSafeSleep(timing.shelf);
            if (!isAlive()) return;

            if (tile) {
                tile.classList.remove('scanning');
                if (shelfExactFound > 0) {
                    tile.classList.add('hit');
                    tile.title = `وُجدت ${shelfExactFound} نتيجة مطابقة في ${sh}`;
                    if (use3dSweep) emgSafeMove3DSweep(sh, true);
                    emgAddLog(`🎯 تم العثور على ${shelfExactFound} تطابق مباشر في الطابق ${sh}!`, 'hit');
                    playEmgTone(880, 0.12, 'triangle', 0.06);
                } else if (shelfFuzzyFound > 0) {
                    tile.classList.add('fuzzy-hit');
                    tile.title = `نتائج شبيهة (${shelfFuzzyFound}) في ${sh}`;
                    emgAddLog(`⚠️ عُثر على ${shelfFuzzyFound} نتيجة شبيهة في الطابق ${sh}.`, 'warn');
                } else {
                    tile.classList.add('clear');
                }
            }
            updateFoundCounter();
        }
        emgSetStage('shelves', activeExact.length ? 'hit' : 'clear', activeExact.length ? `عُثر على ${activeExact.length} طرد` : `خالٍ (${shelvesArr.length} طابق)`);

        // ─── المرحلة 2: فحص الراجعة وغير المعلومة ───
        emgSetStage('special', 'active', 'جاري تدقيق الراجعة وغير المعلومة...');
        emgSetProgress(44, 'جاري التدقيق الخاص في قسم الطرود الراجعة وغير المعلومة...');
        const specialPool = safeShipments.filter(s =>
            s && (
                s.packaging_type === 'راجع' ||
                (s.notes && (s.notes.includes('راجع') || s.notes.includes('غير معلوم'))) ||
                String(s.tracking_number || '').startsWith('UNKNOWN-') ||
                String(s.tracking_number || '').startsWith('RETURN-')
            )
        );
        await emgSafeSleep(timing.stage);
        if (!isAlive()) return;

        specialPool.forEach(item => {
            try {
                const match = emgEvaluateShipmentMatch(item, query, allowFuzzy);
                if (match && match.type === 'exact') specialExact.push({ item, match });
            } catch (_) {}
        });
        if (specialExact.length) {
            emgAddLog(`↩️ عُثر على ${specialExact.length} طرد ضمن الراجعة أو غير المعلومة!`, 'hit');
            playEmgTone(780, 0.1, 'triangle', 0.05);
        } else {
            emgAddLog(`✓ تم فحص ${specialPool.length} طرد راجع/غير معلوم — لا توجد مطابقة.`);
        }
        emgSetStage('special', specialExact.length ? 'hit' : 'clear', specialExact.length ? `عُثر على ${specialExact.length}` : `خالٍ (${specialPool.length})`);
        updateFoundCounter();

        // ─── المرحلة 3: فحص أرشيف المُسلّمة ───
        emgSetStage('archive', 'active', `جاري فحص ${safeArchive.length} طرد مُسلّم...`);
        emgSetProgress(55, `جاري البحث العميق في أرشيف المُسلّمة (${safeArchive.length} طرد)...`);
        await emgSafeSleep(timing.stage);
        if (!isAlive()) return;

        let archChecked = 0;
        for (const item of safeArchive) {
            archChecked++;
            try {
                const match = emgEvaluateShipmentMatch(item, query, allowFuzzy);
                if (!match) continue;
                if (match.type === 'exact') {
                    seenExactIds.add(item.id);
                    archiveExact.push({ item, match });
                } else if (!seenFuzzyIds.has(item.id)) {
                    seenFuzzyIds.add(item.id);
                    fuzzyHits.push({ item, sourceLabel: `أرشيف المُسلّمة (كان في ${item.shelf_id || '-'})`, reason: match.reason, score: match.score });
                }
            } catch (_) {}
        }
        setTxt('emg-cnt-archive', archChecked);
        if (archiveExact.length) {
            emgAddLog(`📁 تم العثور على ${archiveExact.length} طرد داخل أرشيف المُسلّمة!`, 'hit');
            playEmgTone(920, 0.12, 'sine', 0.06);
        } else {
            emgAddLog(`✓ تم فحص ${archChecked} سجل في الأرشيف — لا توجد مطابقة مباشرة.`);
        }
        emgSetStage('archive', archiveExact.length ? 'hit' : 'clear', archiveExact.length ? `مُسلّمة (${archiveExact.length})` : `خالٍ (${archChecked})`);
        updateFoundCounter();

        // ─── المرحلة 4: فحص سجل الحركات الشامل ───
        emgSetStage('audit', 'active', `جاري تدقيق ${safeAudit.length} حركة...`);
        emgSetProgress(69, `جاري فحص سجل الحركات ولقطات (قبل ← بعد) في ${safeAudit.length} حركة...`);
        await emgSafeSleep(timing.stage);
        if (!isAlive()) return;

        safeAudit.forEach(log => {
            try {
                const hit = emgEvaluateAuditMatch(log, query, allowFuzzy);
                if (hit) auditHits.push({ log, reason: hit.reason });
            } catch (_) {}
        });
        setTxt('emg-cnt-audit', safeAudit.length);
        if (auditHits.length) {
            emgAddLog(`📜 عُثر على ${auditHits.length} أثر/حركة في سجل الحركات (Audit Log)!`, 'hit');
            playEmgTone(740, 0.09, 'sine', 0.05);
        } else {
            emgAddLog(`✓ تم تدقيق ${safeAudit.length} حركة في السجل المحلي — لا توجد آثار.`);
        }
        emgSetStage('audit', auditHits.length ? 'hit' : 'clear', auditHits.length ? `عُثر على ${auditHits.length} أثر` : `خالٍ (${safeAudit.length})`);
        updateFoundCounter();

        // ─── المرحلة 5: الشحنات الفاشلة المحلية ───
        emgSetStage('failed', 'active', `جاري فحص ${safeFailed.length} صورة فاشلة...`);
        emgSetProgress(81, `جاري فحص قائمة الشحنات الفاشلة (${safeFailed.length} صورة)...`);
        await emgSafeSleep(timing.stage);
        if (!isAlive()) return;

        const qLow = emgNormalizeDigits(query).toLowerCase();
        safeFailed.forEach(f => {
            const blobTxt = [
                f?.fileName, f?.shelfId, f?.reason,
                f?.partial?.tracking_number, f?.partial?.pkg_code,
                f?.partial?.client_code, f?.partial?.client_name
            ].filter(Boolean).join(' ');
            if (emgNormalizeDigits(blobTxt).toLowerCase().includes(qLow)) {
                failedHits.push(f);
            }
        });
        setTxt('emg-cnt-failed', safeFailed.length);
        if (failedHits.length) {
            emgAddLog(`❗ عُثر على ${failedHits.length} صورة مطابقة داخل الشحنات الفاشلة!`, 'warn');
        } else {
            emgAddLog(`✓ تم فحص ${safeFailed.length} عنصر في الشحنات الفاشلة — لا يوجد تطابق.`);
        }
        emgSetStage('failed', failedHits.length ? 'hit' : 'clear', failedHits.length ? `عُثر على ${failedHits.length}` : `خالٍ (${safeFailed.length})`);
        updateFoundCounter();

        // ─── المرحلة 6: الاستعلام المباشر من Supabase (بمهلة أمان 8 ثوانٍ) ───
        const serverAuditExtra = [];
        if (useLiveDb) {
            emgSetStage('livedb', 'active', 'استعلام حي من Supabase...');
            emgSetProgress(92, 'جاري الاستعلام المباشر من قاعدة بيانات Supabase...');
            await emgSafeSleep(timing.step);
            if (!isAlive()) return;

            const safeQ = emgNormalizeDigits(query).replace(/[,()%*\\'"]/g, '').trim();
            if (safeQ.length >= 2) {
                try {
                    const [shipRes, audRes] = await emgWithTimeout(Promise.all([
                        supabaseClient
                            .from('shipments')
                            .select('*')
                            .or(`tracking_number.ilike.%${safeQ}%,pkg_code.ilike.%${safeQ}%,client_code.ilike.%${safeQ}%,client_name.ilike.%${safeQ}%,notes.ilike.%${safeQ}%`)
                            .limit(50),
                        supabaseClient
                            .from('audit_logs')
                            .select('*')
                            .or(`tracking_number.ilike.%${safeQ}%,pkg_code.ilike.%${safeQ}%,client_code.ilike.%${safeQ}%,client_name.ilike.%${safeQ}%,details.ilike.%${safeQ}%`)
                            .order('created_at', { ascending: false })
                            .limit(50)
                    ]), 8000);

                    if (shipRes?.data?.length) {
                        shipRes.data.forEach(row => {
                            if (!seenExactIds.has(row.id)) {
                                seenExactIds.add(row.id);
                                liveDbExtra.push(row);
                            }
                        });
                    }
                    const localLogIds = new Set(auditHits.map(h => h.log.id));
                    if (audRes?.data?.length) {
                        audRes.data.forEach(row => {
                            if (!localLogIds.has(row.id)) {
                                serverAuditExtra.push(row);
                                auditHits.push({ log: row, reason: 'اكتُشفت مباشرة من أرشيف السيرفر (أقدم من الذاكرة المحلية)' });
                            }
                        });
                    }

                    const dbStateLabel = (liveDbExtra.length || serverAuditExtra.length)
                        ? `+${liveDbExtra.length + serverAuditExtra.length} جديد`
                        : 'متزامن ✓';
                    setTxt('emg-cnt-livedb', dbStateLabel);
                    emgAddLog(
                        (liveDbExtra.length || serverAuditExtra.length)
                            ? `🗄️ اكتشف الاستعلام المباشر ${liveDbExtra.length} شحنة و ${serverAuditExtra.length} حركة إضافية على السيرفر!`
                            : '✓ الاستعلام المباشر من Supabase اكتمل — الذاكرة متزامنة تماماً.',
                        (liveDbExtra.length || serverAuditExtra.length) ? 'hit' : ''
                    );
                } catch (err) {
                    setTxt('emg-cnt-livedb', 'انتهت المهلة');
                    emgAddLog(`⚠️ تعذر إكمال الاستعلام المباشر من السيرفر: ${err.message || err}`, 'err');
                }
            } else {
                setTxt('emg-cnt-livedb', 'قصير جداً');
                emgAddLog('تم تخطي الاستعلام النصي الواسع على السيرفر لقِصر عبارة البحث.', 'warn');
            }
            emgSetStage('livedb', (liveDbExtra.length || serverAuditExtra.length || fuzzyHits.length) ? 'hit' : 'clear',
                (liveDbExtra.length || fuzzyHits.length) ? `${liveDbExtra.length} سيرفر | ${fuzzyHits.length} شبيه` : 'اكتمل ✓');
        } else {
            emgSetStage('livedb', 'clear', allowFuzzy ? `شبيهات: ${fuzzyHits.length}` : 'متخطّى');
        }

        if (!isAlive()) return;
        emgRestoreIdleControls();
        updateFoundCounter();

        const elapsedSec = ((Date.now() - emgScanStartTime) / 1000).toFixed(1);
        const hasExactFound = activeExact.length > 0 || archiveExact.length > 0 || liveDbExtra.length > 0;
        const hasAnyTrace = hasExactFound || auditHits.length > 0 || failedHits.length > 0 || fuzzyHits.length > 0;

        emgRadarDot?.classList.add(hasAnyTrace ? 'done-ok' : 'done-miss');
        emgSetProgress(100, hasExactFound
            ? `✅ اكتمل الفحص الشامل خلال ${elapsedSec} ثانية — تم العثور على الشحنة!`
            : hasAnyTrace
                ? `⚠️ اكتمل الفحص خلال ${elapsedSec} ثانية — عُثر على آثار أو نتائج قريبة.`
                : `❌ اكتمل الفحص خلال ${elapsedSec} ثانية — لم يُعثر على أي أثر في النظام.`);

        if (hasExactFound) {
            playEmgTone(784, 0.1, 'triangle', 0.06);
            setTimeout(() => playEmgTone(1046, 0.18, 'triangle', 0.06), 120);
        } else if (hasAnyTrace) {
            playEmgTone(580, 0.14, 'triangle', 0.05);
        } else {
            playEmgTone(300, 0.18, 'sawtooth', 0.04);
            setTimeout(() => playEmgTone(240, 0.24, 'sawtooth', 0.04), 190);
        }

        emgLastAuditHits = auditHits.map(x => x.log);
        fuzzyHits.sort((a, b) => b.score - a.score);

        let verdictCls = 'missing';
        let verdictTitle = '❌ لم يتم العثور على أي أثر لهذه الشحنة داخل النظام';
        let verdictDesc = `تم مسح جميع الطوابق (${shelvesArr.length})، قسم الراجعة وغير المعلومة، أرشيف المُسلّمة (${safeArchive.length})، سجل الحركات (${safeAudit.length})، والشحنات الفاشلة (${safeFailed.length}) بدون أي تطابق. تحقق من رقم التتبع أو قد تكون الشحنة لم تُدخل للنظام بعد.`;

        if (activeExact.length > 0) {
            const shelvesList = [...new Set(activeExact.map(x => x.item.shelf_id))];
            verdictCls = 'found';
            verdictTitle = `🎯 تم العثور على الشحنة فعلياً داخل المستودع! (${activeExact.length} طرد)`;
            verdictDesc = `موجودة حالياً على الطوابق: ${shelvesList.join(' ، ')}${archiveExact.length ? ` (وتوجد أيضاً ${archiveExact.length} قطعة مسلّمة في الأرشيف)` : ''}.`;
        } else if (archiveExact.length > 0) {
            verdictCls = 'found';
            verdictTitle = `📁 الشحنة ليست على الرفوف لأنها مُسلّمة بالفعل! (${archiveExact.length} طرد في الأرشيف)`;
            verdictDesc = `آخر تسليم مسجّل بتاريخ: ${formatDateExact(archiveExact[0].item.delivered_at)} — كانت في طابق: ${archiveExact[0].item.shelf_id || '-'}.`;
        } else if (liveDbExtra.length > 0) {
            verdictCls = 'found';
            verdictTitle = `🗄️ تم العثور على ${liveDbExtra.length} سجل مباشر على سيرفر Supabase!`;
            verdictDesc = 'كانت خارج الذاكرة المحلية الحالية — يمكنك تحديث البيانات لعرضها في مكانها.';
        } else if (auditHits.length > 0 || failedHits.length > 0 || fuzzyHits.length > 0) {
            verdictCls = 'partial';
            verdictTitle = '⚠️ لم تُوجد مطابقة تامة حالياً — لكن عُثر على آثار أو نتائج قريبة!';
            verdictDesc = `راجع الأقسام بالأسفل: ${auditHits.length} حركة في السجل، ${failedHits.length} عنصر في الفاشلة، و ${fuzzyHits.length} شحنة قريبة/شبيهة.`;
        }

        emgVerdictBanner.className = `emg-verdict-banner ${verdictCls}`;
        emgVerdictBanner.innerHTML = `<h3>${escHtml(verdictTitle)}</h3><p>${escHtml(verdictDesc)}</p>`;

        emgSummaryKpis.innerHTML = `
            <div class="emg-kpi-box ${activeExact.length ? 'has-hit' : ''}"><span>على الرفوف الآن</span><strong>${activeExact.length}</strong></div>
            <div class="emg-kpi-box ${specialExact.length ? 'has-warn' : ''}"><span>راجع / غير معلوم</span><strong>${specialExact.length}</strong></div>
            <div class="emg-kpi-box ${archiveExact.length ? 'has-hit' : ''}"><span>أرشيف المُسلّمة</span><strong>${archiveExact.length}</strong></div>
            <div class="emg-kpi-box ${auditHits.length ? 'has-warn' : ''}"><span>سجل الحركات</span><strong>${auditHits.length}</strong></div>
            <div class="emg-kpi-box ${failedHits.length ? 'has-warn' : ''}"><span>الشحنات الفاشلة</span><strong>${failedHits.length}</strong></div>
            <div class="emg-kpi-box ${fuzzyHits.length ? 'has-warn' : ''}"><span>شبيهات (إملائية)</span><strong>${fuzzyHits.length}</strong></div>
        `;

        const sectionsHtml = [];
        sectionsHtml.push(`
            <div class="emg-section-box">
                <div class="emg-section-head"><h4>📦 1. الشحنات الموجودة حالياً على الرفوف (${activeExact.length})</h4></div>
                ${activeExact.length
                    ? `<div class="shipments-list">${activeExact.map(x => emgRenderShipmentCard(x.item, 'موجودة بالمخزن', 'badge-success', x.match.reason)).join('')}</div>`
                    : '<div class="emg-empty-note">لا توجد مطابقة مباشرة على أي رف من الرفوف الحالية.</div>'}
            </div>
        `);

        if (liveDbExtra.length > 0) {
            sectionsHtml.push(`
                <div class="emg-section-box" style="border-right:4px solid #2563eb;">
                    <div class="emg-section-head"><h4>🗄️ اكتُشفت مباشرة على سيرفر Supabase (${liveDbExtra.length})</h4></div>
                    <div class="shipments-list">${liveDbExtra.map(item => emgRenderShipmentCard(item, item.status === 'delivered' ? 'أرشيف (سيرفر)' : 'مخزن (سيرفر)', 'badge-warning', 'استعلام حي من القاعدة')).join('')}</div>
                </div>
            `);
        }

        if (specialExact.length > 0) {
            sectionsHtml.push(`
                <div class="emg-section-box" style="border-right:4px solid #d97706;">
                    <div class="emg-section-head"><h4>↩️ 2. تنبيه: ضمن قسم الراجعة أو غير المعلومة (${specialExact.length})</h4></div>
                    <div class="shipments-list">${specialExact.map(x => emgRenderShipmentCard(x.item, 'راجع / غير معلوم', 'badge-returned', x.match.reason)).join('')}</div>
                </div>
            `);
        }

        sectionsHtml.push(`
            <div class="emg-section-box">
                <div class="emg-section-head"><h4>📁 3. أرشيف الشحنات المُسلّمة (${archiveExact.length})</h4></div>
                ${archiveExact.length
                    ? `<div class="shipments-list">${archiveExact.map(x => emgRenderShipmentCard(x.item, 'مُسلّمة (الأرشيف)', 'badge', x.match.reason)).join('')}</div>`
                    : '<div class="emg-empty-note">لا توجد مطابقة داخل أرشيف الشحنات المُسلّمة.</div>'}
            </div>
        `);

        sectionsHtml.push(`
            <div class="emg-section-box">
                <div class="emg-section-head"><h4>📜 4. آثار الشحنة في سجل الحركات الشامل (${auditHits.length})</h4></div>
                ${auditHits.length
                    ? `<div class="audit-list">${auditHits.map((h, idx) => {
                        const log = h.log;
                        const m = extractAuditMeta(log);
                        return `
                            <div class="audit-item">
                                <div class="audit-info">
                                    <div style="display:flex;flex-wrap:wrap;align-items:center;gap:5px;">
                                        <span class="audit-tag tag-${log.action_type}">${escHtml(log.action_type)}</span>
                                        <span class="badge-actor">👤 ${escHtml(m.actor)}</span>
                                        <span class="emg-match-reason">${escHtml(h.reason)}</span>
                                        <strong>${escHtml(log.pkg_code || log.tracking_number || '-')}</strong>
                                    </div>
                                    <div class="audit-meta-chips">
                                        ${log.from_shelf ? `<span class="spec-chip">من: ${escHtml(log.from_shelf)}</span>` : ''}
                                        ${log.to_shelf ? `<span class="spec-chip">إلى: ${escHtml(log.to_shelf)}</span>` : ''}
                                        <span class="spec-chip">${escHtml(m.source)}</span>
                                    </div>
                                    <div class="shipment-meta">${escHtml(m.cleanDetails || '-')}</div>
                                </div>
                                <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;">
                                    <div class="audit-time">${formatDateExact(log.created_at)}</div>
                                    <button type="button" class="btn-forensic" data-emg-log="${idx}">🔍 التفاصيل الدقيقة</button>
                                </div>
                            </div>
                        `;
                    }).join('')}</div>`
                    : '<div class="emg-empty-note">لا توجد أي حركات مسجّلة تخص هذا الرقم في سجل الحركات.</div>'}
            </div>
        `);

        sectionsHtml.push(`
            <div class="emg-section-box">
                <div class="emg-section-head">
                    <h4>❗ 5. قائمة الشحنات الفاشلة (${failedHits.length})</h4>
                    ${failedHits.length ? '<button type="button" class="btn btn-warning" data-emg-open-failed="1">فتح قائمة الفاشلة</button>' : ''}
                </div>
                ${failedHits.length
                    ? `<div class="failed-list">${failedHits.map(f => `
                        <div class="failed-card">
                            ${f.previewUrl ? `<img src="${f.previewUrl}" class="failed-thumb" alt="failed">` : '<div class="failed-thumb" style="display:flex;align-items:center;justify-content:center;color:#94a3b8;">صورة</div>'}
                            <div class="failed-info">
                                <strong>${escHtml(f.fileName || 'صورة ستيكر')} — طابق مقترح: ${escHtml(f.shelfId || '-')}</strong>
                                <div class="failed-reason">${escHtml(f.reason || 'فشل تحليل/حفظ')}</div>
                                <div class="shipment-meta">تتبع مقروء جزئياً: ${escHtml(f.partial?.tracking_number || '-')} | عميل: ${escHtml(f.partial?.client_name || '-')}</div>
                            </div>
                        </div>`).join('')}</div>`
                    : '<div class="emg-empty-note">لا توجد صور مطابقة في قائمة الشحنات الفاشلة على هذا الجهاز.</div>'}
            </div>
        `);

        if (allowFuzzy) {
            sectionsHtml.push(`
                <div class="emg-section-box">
                    <div class="emg-section-head"><h4>🔎 6. تطابقات قريبة وشبيهة / أخطاء إملائية محتملة (${fuzzyHits.length})</h4></div>
                    ${fuzzyHits.length
                        ? `<div class="shipments-list">${fuzzyHits.map(x => emgRenderShipmentCard(x.item, x.sourceLabel, 'badge-warning', x.reason)).join('')}</div>`
                        : '<div class="emg-empty-note">لم تُكتشف أرقام أو رموز شبيهة قريبة من عبارة البحث.</div>'}
                </div>
            `);
        }

        emgResultsSections.innerHTML = sectionsHtml.join('');
        emgResultsPanel.classList.remove('hidden');
        emgCopyReportBtn?.classList.remove('hidden');
        emgPrintReportBtn?.classList.remove('hidden');

        emgLastResultData = {
            query, elapsedSec, verdictTitle, verdictDesc,
            activeExact, specialExact, archiveExact, auditHits, failedHits, liveDbExtra, fuzzyHits
        };
        emgLastReportText = [
            `=== تقرير فحص وضع الطوارئ — الوسام إكسبريس ===`,
            `العبارة المفحوصة: ${query}`,
            `تاريخ الفحص: ${formatDateExact(new Date().toISOString())} | المدة: ${elapsedSec} ثانية`,
            `الفاحص: ${currentUser?.display_name || 'النظام'}`,
            `النتيجة: ${verdictTitle}`,
            `${verdictDesc}`,
            `-------------------------------------------`,
            `• على الرفوف الحالية: ${activeExact.length}`,
            `• راجع / غير معلوم: ${specialExact.length}`,
            `• أرشيف المُسلّمة: ${archiveExact.length}`,
            `• سجل الحركات: ${auditHits.length}`,
            `• الشحنات الفاشلة: ${failedHits.length}`,
            `• إضافات السيرفر المباشر: ${liveDbExtra.length}`,
            `• نتائج قريبة/شبيهة: ${fuzzyHits.length}`
        ].join('\n');

        logAudit('فحص طوارئ', {
            tracking_number: query,
            source: 'وضع الطوارئ (فحص شامل)',
            details: `فحص طوارئ عن "${query}" (${elapsedSec} ث) — الرفوف: ${activeExact.length} | الأرشيف: ${archiveExact.length} | السجل: ${auditHits.length} | الفاشلة: ${failedHits.length} | شبيهات: ${fuzzyHits.length}`
        });
    } catch (fatalErr) {
        console.error('Emergency scan fatal error:', fatalErr);
        emgRestoreIdleControls();
        emgRadarDot?.classList.add('done-miss');
        emgSetProgress(parseInt(emgPctText?.textContent, 10) || 0, `⚠️ تعذّر إكمال الفحص بسبب خطأ: ${fatalErr.message || fatalErr}`);
        emgAddLog(`❌ خطأ تقني أوقف الفحص: ${fatalErr.message || fatalErr}`, 'err');
        showToast(`حدث خطأ أثناء الفحص: ${fatalErr.message || fatalErr}`, 'error');
    }
}

// اعتراض إرسال النموذج بالطور الأسبق (capture) ليعمل المحرك المحمي فوراً بدون لمس العناصر الأصلية
emgSearchForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    runEmergencyDeepScanSafe(emgQueryInput?.value || '');
}, true);

// ==========================================
// 21. التمثال العملاق للمدير بجانب المخزن (يتغير تلقائياً مع شخصيتك)
// ==========================================
const MANAGER_STATUE_CONFIG = {
    title: 'يوسف ( المدير )',
    subTitle: 'المخزن الذكي — الوسام إكسبريس',
    side: 'right',    // غيّرها إلى 'left' إذا كنت تريده على الجهة اليسرى من المخزن
    offsetX: 0,       // إزاحة إضافية يمين (+) أو يسار (-)
    offsetZ: 0,       // إزاحة إضافية للأمام (+) أو للخلف (-)
    scale: 4.5,       // حجم التمثال العملاق (جرّب 3.8 إلى 5.5 حسب رغبتك)
    facingAngle: null // null = توجيه تلقائي مائل نحو الكاميرا، أو ضع زاوية بالراديان مثل 0
};

let managerStatueRoot = null;
let managerStatueAvatar = null;
let managerStatueLimbs = null;
let managerStatueLabel = null;
let managerStatueRing = null;
let managerStatuePlinthMat = null;
let managerStatueLight = null;
let managerStatueSig = '';
let managerStatueBasePos = null;
let managerStatueAnimFrame = null;
let managerStatueChannelBound = false;

function isManagerProfile(user) {
    if (!user) return false;
    const uname = String(user.username || '').trim().toLowerCase();
    const dname = String(user.display_name || '');
    return Boolean(user.is_admin) || uname === 'admin' || dname.includes('يوسف');
}

function getStatueAvatarSig(cfg) {
    const base = typeof DEFAULT_AVATAR !== 'undefined' ? DEFAULT_AVATAR : {
        gender: 'male', skin: '#f5cba7', hairStyle: 'short', hairColor: '#1e293b',
        shirtColor: '#2563eb', pantsColor: '#1e293b', accessory: 'none'
    };
    const c = { ...base, ...(cfg || {}) };
    return [
        c.gender, c.skin, c.hairStyle, c.hairColor, c.shirtColor, c.pantsColor, c.accessory
    ].map(x => String(x || '')).join('|');
}

function readCachedManagerAvatar() {
    try {
        const raw = localStorage.getItem('wh_manager_statue_avatar');
        return raw ? JSON.parse(raw) : null;
    } catch (_) {
        return null;
    }
}

function saveCachedManagerAvatar(cfg) {
    try {
        if (cfg && typeof cfg === 'object') {
            localStorage.setItem('wh_manager_statue_avatar', JSON.stringify(cfg));
        }
    } catch (_) {}
}

function readAvatarFromStudioForm() {
    return {
        gender: document.getElementById('av-gender')?.value || 'male',
        hairStyle: document.getElementById('av-hair-style')?.value || 'short',
        skin: document.getElementById('av-skin')?.value || '#f5cba7',
        hairColor: document.getElementById('av-hair-color')?.value || '#1e293b',
        shirtColor: document.getElementById('av-shirt-color')?.value || '#2563eb',
        pantsColor: document.getElementById('av-pants-color')?.value || '#1e293b',
        accessory: document.getElementById('av-accessory')?.value || 'none'
    };
}

// حساب مكان التمثال بدقة بجانب الجدار الخارجي للمخزن بدون تداخل مع أي رف
function computeManagerStatuePosition() {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    let found = false;

    const addPt = (x, z) => {
        if (!Number.isFinite(x) || !Number.isFinite(z)) return;
        found = true;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
    };

    if (typeof shelfRegistry !== 'undefined' && shelfRegistry) {
        shelfRegistry.forEach((_, shelfId) => {
            const p = typeof emgSafeShelfPos === 'function'
                ? emgSafeShelfPos(shelfId)
                : (typeof getShelfWorldPositionSafe === 'function' ? getShelfWorldPositionSafe(shelfId) : null);
            if (p) addPt(p.x, p.z);
        });
    }

    if (typeof ZONE_NODES !== 'undefined' && ZONE_NODES) {
        Object.values(ZONE_NODES).forEach(n => {
            if (n && Number.isFinite(n.x) && Number.isFinite(n.z)) addPt(n.x, n.z);
        });
    }

    if (!found) {
        minX = -6; maxX = 6; minZ = -6; maxZ = 6;
    }

    const cz = (minZ + maxZ) / 2;
    const isLeft = MANAGER_STATUE_CONFIG.side === 'left';
    const gapFromWall = isLeft ? -6.2 : 5.6;
    const x = (isLeft ? minX : maxX) + gapFromWall + MANAGER_STATUE_CONFIG.offsetX;
    const z = cz + 1.2 + MANAGER_STATUE_CONFIG.offsetZ;

    return new THREE.Vector3(x, 0, z);
}

// رسم لافتة ملكية فائقة الوضوح فوق رأس التمثال (مع تاج ذهبي مرسوم)
function createManagerBannerSprite(text) {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 300;
    const ctx = canvas.getContext('2d');

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // تاج ذهبي ملكي فوق الإطار
    const cx = canvas.width / 2;
    ctx.save();
    ctx.fillStyle = '#fbbf24';
    ctx.strokeStyle = '#92400e';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(cx - 56, 78);
    ctx.lineTo(cx - 66, 26);
    ctx.lineTo(cx - 24, 52);
    ctx.lineTo(cx, 10);
    ctx.lineTo(cx + 24, 52);
    ctx.lineTo(cx + 66, 26);
    ctx.lineTo(cx + 56, 78);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // جواهر صغيرة على رؤوس التاج
    [
        [cx - 66, 26], [cx, 10], [cx + 66, 26]
    ].forEach(([gx, gy]) => {
        ctx.beginPath();
        ctx.arc(gx, gy, 7, 0, Math.PI * 2);
        ctx.fillStyle = '#fef08a';
        ctx.fill();
        ctx.stroke();
    });
    ctx.restore();

    // خلفية اللافتة الملكية
    const rx = 56, ry = 88, rw = canvas.width - 112, rh = 186, rad = 42;
    const bgGrad = ctx.createLinearGradient(0, ry, 0, ry + rh);
    bgGrad.addColorStop(0, 'rgba(15, 23, 42, 0.96)');
    bgGrad.addColorStop(1, 'rgba(30, 58, 138, 0.96)');

    ctx.save();
    ctx.shadowColor = 'rgba(245, 158, 11, 0.55)';
    ctx.shadowBlur = 22;
    ctx.fillStyle = bgGrad;
    ctx.beginPath();
    ctx.roundRect(rx, ry, rw, rh, rad);
    ctx.fill();
    ctx.restore();

    // إطار ذهبي مزدوج
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.roundRect(rx, ry, rw, rh, rad);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(254, 240, 138, 0.5)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(rx + 14, ry + 14, rw - 28, rh - 28, rad - 12);
    ctx.stroke();

    // نص الاسم فوق التمثال
    ctx.direction = 'rtl';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const txtGrad = ctx.createLinearGradient(0, ry + 35, 0, ry + rh - 35);
    txtGrad.addColorStop(0, '#fef9c3');
    txtGrad.addColorStop(0.55, '#fde047');
    txtGrad.addColorStop(1, '#f59e0b');

    ctx.font = 'bold 84px Tahoma, "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.fillText(text, cx + 3, ry + rh / 2 + 5);
    ctx.fillStyle = txtGrad;
    ctx.fillText(text, cx, ry + rh / 2);

    const tex = new THREE.CanvasTexture(canvas);
    if ('colorSpace' in tex && THREE.SRGBColorSpace) {
        tex.colorSpace = THREE.SRGBColorSpace;
    }
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(8.6, 2.52, 1);
    sprite.renderOrder = 999;
    return sprite;
}

// لوحة نحاسية أنيقة على واجهة القاعدة
function createPedestalPlaqueMesh(subText) {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, 512, 128);
    grad.addColorStop(0, '#78350f');
    grad.addColorStop(0.5, '#d97706');
    grad.addColorStop(1, '#92400e');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(4, 4, 504, 120, 18);
    ctx.fill();

    ctx.strokeStyle = '#fde68a';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(12, 12, 488, 104, 12);
    ctx.stroke();

    ctx.direction = 'rtl';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fef9c3';
    ctx.font = 'bold 31px Tahoma, "Segoe UI", Arial, sans-serif';
    ctx.fillText(subText, 256, 65);

    const tex = new THREE.CanvasTexture(canvas);
    if ('colorSpace' in tex && THREE.SRGBColorSpace) {
        tex.colorSpace = THREE.SRGBColorSpace;
    }
    return new THREE.Mesh(
        new THREE.PlaneGeometry(2.8, 0.68),
        new THREE.MeshBasicMaterial({ map: tex, transparent: true })
    );
}

function disposeObject3D(obj) {
    if (!obj) return;
    obj.traverse(child => {
        try {
            if (child.geometry) child.geometry.dispose();
            if (child.material) {
                const mats = Array.isArray(child.material) ? child.material : [child.material];
                mats.forEach(m => {
                    if (m.map && m.map.dispose) m.map.dispose();
                    if (m.dispose) m.dispose();
                });
            }
        } catch (_) {}
    });
}

function updateManagerStatueTheme() {
    const isDark = document.body.classList.contains('dark-mode');
    if (managerStatuePlinthMat) {
        managerStatuePlinthMat.color.setHex(isDark ? 0x1e293b : 0xf8fafc);
    }
    if (managerStatueLight) {
        managerStatueLight.intensity = isDark ? 1.8 : 0.7;
    }
}

function ensureManagerStatuePedestal() {
    if (managerStatueRoot) return;
    managerStatueBasePos = computeManagerStatuePosition();

    managerStatueRoot = new THREE.Group();
    managerStatueRoot.name = 'manager-giant-statue-root';
    managerStatueRoot.position.copy(managerStatueBasePos);

    const facing = MANAGER_STATUE_CONFIG.facingAngle !== null
        ? MANAGER_STATUE_CONFIG.facingAngle
        : (MANAGER_STATUE_CONFIG.side === 'left' ? 0.22 : -0.22);
    managerStatueRoot.rotation.y = facing;

    const goldMat = new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0x92400e,
        emissiveIntensity: 0.22,
        metalness: 0.82,
        roughness: 0.24
    });

    const darkMarbleMat = new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        metalness: 0.25,
        roughness: 0.35
    });

    const isDark = document.body.classList.contains('dark-mode');
    managerStatuePlinthMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0x1e293b : 0xf8fafc,
        metalness: 0.12,
        roughness: 0.3
    });

    // الدرجة السفلية العريضة
    const step1 = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.48, 5.2), darkMarbleMat);
    step1.position.y = 0.24;
    step1.receiveShadow = true;
    step1.castShadow = true;
    managerStatueRoot.add(step1);

    // حزام ذهبي للدرجة السفلية
    const trim1 = new THREE.Mesh(new THREE.BoxGeometry(5.32, 0.1, 5.32), goldMat);
    trim1.position.y = 0.48;
    managerStatueRoot.add(trim1);

    // بدن المنصة الرخامية
    const step2 = new THREE.Mesh(new THREE.BoxGeometry(3.9, 1.05, 3.9), managerStatuePlinthMat);
    step2.position.y = 1.04;
    step2.receiveShadow = true;
    step2.castShadow = true;
    managerStatueRoot.add(step2);

    // غطاء المنصة الذهبي العلوي
    const topCap = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.16, 4.2), goldMat);
    topCap.position.y = 1.62;
    topCap.receiveShadow = true;
    topCap.castShadow = true;
    managerStatueRoot.add(topCap);

    // لوحة أمامية ذهبية على القاعدة
    const plaque = createPedestalPlaqueMesh(MANAGER_STATUE_CONFIG.subTitle);
    plaque.position.set(0, 1.04, 1.98);
    managerStatueRoot.add(plaque);

    // حلقة هالة ذهبية مضيئة تدور بهدوء حول القاعدة
    managerStatueRing = new THREE.Mesh(
        new THREE.TorusGeometry(3.15, 0.07, 14, 64),
        new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.72 })
    );
    managerStatueRing.rotation.x = Math.PI / 2;
    managerStatueRing.position.y = 0.12;
    managerStatueRoot.add(managerStatueRing);

    // إضاءة درامية ناعمة تبرز التمثال في الوضع النهاري والليلي
    managerStatueLight = new THREE.PointLight(0xfde68a, isDark ? 1.8 : 0.7, 22, 1.4);
    managerStatueLight.position.set(0, 7.5, 4.5);
    managerStatueRoot.add(managerStatueLight);

    scene.add(managerStatueRoot);
}

function buildOrUpdateManagerStatue(avatarCfg) {
    if (typeof scene === 'undefined' || !scene || typeof createRobloxAvatarMesh !== 'function') return;

    const base = typeof DEFAULT_AVATAR !== 'undefined' ? DEFAULT_AVATAR : {
        gender: 'male', skin: '#f5cba7', hairStyle: 'short', hairColor: '#1e293b',
        shirtColor: '#2563eb', pantsColor: '#1e293b', accessory: 'none'
    };
    const mergedCfg = { ...base, ...(avatarCfg || {}) };
    const nextSig = getStatueAvatarSig(mergedCfg);

    if (managerStatueRoot && managerStatueAvatar && nextSig === managerStatueSig) return;

    ensureManagerStatuePedestal();

    // إزالة التمثال القديم قبل بناء الجديد
    if (managerStatueAvatar) {
        managerStatueRoot.remove(managerStatueAvatar);
        disposeObject3D(managerStatueAvatar);
        managerStatueAvatar = null;
        managerStatueLimbs = null;
    }
    if (managerStatueLabel) {
        managerStatueRoot.remove(managerStatueLabel);
        disposeObject3D(managerStatueLabel);
        managerStatueLabel = null;
    }

    const built = createRobloxAvatarMesh(MANAGER_STATUE_CONFIG.title, mergedCfg);

    // إزالة الاسم الصغير الموجود داخل الشخصية الأصلية لمنع تكرار الاسم
    const spritesToRemove = [];
    built.group.traverse(child => {
        if (child.isSprite) spritesToRemove.push(child);
        if (child.isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;
        }
    });
    spritesToRemove.forEach(sp => { if (sp.parent) sp.parent.remove(sp); });

    // تكبير التمثال إلى حجم عملاق وتثبيت قدميه تماماً فوق المنصة الذهبية
    built.group.scale.setScalar(MANAGER_STATUE_CONFIG.scale);
    built.group.position.set(0, 0, 0);
    built.group.updateMatrixWorld(true);

    const bbox = new THREE.Box3().setFromObject(built.group);
    const pedestalTopY = 1.70;
    const minY = Number.isFinite(bbox.min.y) ? bbox.min.y : 0;
    const maxY = Number.isFinite(bbox.max.y) ? bbox.max.y : 8;
    built.group.position.y = pedestalTopY - minY;

    // وضعية وقوف فخمة (ذراع مرفوعة قليلاً للترحيب)
    if (built.limbs?.rightArmPivot) built.limbs.rightArmPivot.rotation.x = -0.35;
    if (built.limbs?.leftArmPivot) built.limbs.leftArmPivot.rotation.z = 0.08;

    managerStatueRoot.add(built.group);
    managerStatueAvatar = built.group;
    managerStatueLimbs = built.limbs;
    managerStatueSig = nextSig;

    // تثبيت اللافتة الملكية الكبيرة فوق رأس التمثال
    const statueHeadTopY = pedestalTopY + (maxY - minY);
    managerStatueLabel = createManagerBannerSprite(MANAGER_STATUE_CONFIG.title);
    managerStatueLabel.position.set(0, statueHeadTopY + 1.85, 0);
    managerStatueLabel.userData.baseY = statueHeadTopY + 1.85;
    managerStatueRoot.add(managerStatueLabel);

    saveCachedManagerAvatar(mergedCfg);
    startManagerStatueAnimation();
}

function startManagerStatueAnimation() {
    if (managerStatueAnimFrame) return;
    const tick = (nowMs) => {
        managerStatueAnimFrame = requestAnimationFrame(tick);
        if (!managerStatueRoot) return;
        const t = nowMs * 0.001;

        if (managerStatueRing) {
            managerStatueRing.rotation.z = t * 0.55;
            managerStatueRing.material.opacity = 0.58 + Math.sin(t * 2.2) * 0.2;
        }
        if (managerStatueLabel && managerStatueLabel.userData.baseY !== undefined) {
            managerStatueLabel.position.y = managerStatueLabel.userData.baseY + Math.sin(t * 1.9) * 0.16;
        }
        if (managerStatueLimbs?.rightArmPivot) {
            managerStatueLimbs.rightArmPivot.rotation.x = -0.35 + Math.sin(t * 1.6) * 0.09;
        }
    };
    managerStatueAnimFrame = requestAnimationFrame(tick);
}

async function fetchLatestManagerAvatarFromDB() {
    if (typeof supabaseClient === 'undefined' || !supabaseClient) return null;
    try {
        const { data, error } = await supabaseClient
            .from('warehouse_users')
            .select('username, display_name, is_admin, avatar')
            .or('is_admin.eq.true,display_name.ilike.%يوسف%')
            .limit(8);

        if (error || !data || !data.length) return null;
        const target = data.find(u => String(u.display_name || '').includes('يوسف'))
            || data.find(u => u.is_admin)
            || data[0];
        return target?.avatar || null;
    } catch (_) {
        return null;
    }
}

async function syncManagerStatueNow() {
    // 1) إذا كنت أنت يوسف/المدير استخدم شخصيتك الحالية فوراً
    if (typeof currentUser !== 'undefined' && isManagerProfile(currentUser) && currentUser.avatar) {
        buildOrUpdateManagerStatue(currentUser.avatar);
        return;
    }

    // 2) فحص جلسات المتواجدين الآن (لرؤية أي تحديث مباشر من المدير)
    if (typeof liveUsersCache !== 'undefined' && liveUsersCache) {
        for (const u of liveUsersCache.values()) {
            if (isManagerProfile(u) && u.avatar) {
                buildOrUpdateManagerStatue(u.avatar);
                return;
            }
        }
    }

    // 3) عرض النسخة المخزّنة محلياً مؤقتاً ثم الجلب من قاعدة البيانات
    const cached = readCachedManagerAvatar();
    if (cached && !managerStatueAvatar) {
        buildOrUpdateManagerStatue(cached);
    }

    const dbAvatar = await fetchLatestManagerAvatarFromDB();
    if (dbAvatar) {
        buildOrUpdateManagerStatue(dbAvatar);
    } else if (!managerStatueAvatar) {
        buildOrUpdateManagerStatue(cached || (typeof DEFAULT_AVATAR !== 'undefined' ? DEFAULT_AVATAR : null));
    }
}

function bindManagerStatueRealtime() {
    if (managerStatueChannelBound) return;
    managerStatueChannelBound = true;

    // تحديث فوري بمجرد الضغط على زر حفظ الشخصية
    document.getElementById('save-avatar-btn')?.addEventListener('click', () => {
        if (!isManagerProfile(currentUser)) return;
        const freshCfg = readAvatarFromStudioForm();
        buildOrUpdateManagerStatue(freshCfg);
        if (typeof presenceChannel !== 'undefined' && presenceChannel) {
            presenceChannel.send({
                type: 'broadcast',
                event: 'manager_statue_update',
                payload: { avatar: freshCfg }
            }).catch(() => {});
        }
        setTimeout(() => {
            if (currentUser?.avatar) buildOrUpdateManagerStatue(currentUser.avatar);
        }, 700);
    });

    // مواكبة تغيير الوضع الليلي / النهاري
    document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
        setTimeout(updateManagerStatueTheme, 60);
    });

    // متابعة أي تغيير في حساب المدير من جدول المستخدمين مباشرةً
    if (typeof supabaseClient !== 'undefined' && supabaseClient) {
        supabaseClient
            .channel('manager-statue-sync-v1')
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'warehouse_users' }, ({ new: row }) => {
                if (row && isManagerProfile(row) && row.avatar) {
                    buildOrUpdateManagerStatue(row.avatar);
                }
            })
            .subscribe();
    }

    // متابعة مستمرة خفيفة لتحديث التمثال إذا بدّل المدير ملابسه من أي جهاز آخر
    setInterval(() => {
        if (typeof currentUser !== 'undefined' && isManagerProfile(currentUser) && currentUser.avatar) {
            if (getStatueAvatarSig(currentUser.avatar) !== managerStatueSig) {
                buildOrUpdateManagerStatue(currentUser.avatar);
            }
            return;
        }
        if (typeof liveUsersCache !== 'undefined' && liveUsersCache) {
            for (const u of liveUsersCache.values()) {
                if (isManagerProfile(u) && u.avatar && getStatueAvatarSig(u.avatar) !== managerStatueSig) {
                    buildOrUpdateManagerStatue(u.avatar);
                    break;
                }
            }
        }
    }, 1500);
}

// التشغيل الآمن بعد اكتمال بناء المخزن والرفوف
(function bootManagerStatueWhenReady(attempt = 0) {
    const ready = typeof scene !== 'undefined' && scene && typeof shelfRegistry !== 'undefined' && shelfRegistry.size > 0;
    if (ready || attempt >= 25) {
        bindManagerStatueRealtime();
        syncManagerStatueNow();
    } else {
        setTimeout(() => bootManagerStatueWhenReady(attempt + 1), 250);
    }
})();

// ==========================================
// 22. مساعد المخزن الذكي المشترك (AI Warehouse Copilot + صلاحية)
//     + فحص حالة الكرتون تلقائياً بالرؤية الذكية (Auto Damage Check)
// ==========================================

// ------------------------------------------
// 1. أدوات مشتركة لقراءة مفتاح الـ API والاتصال بـ Gemini بمرونة
// ------------------------------------------
function getGeminiApiKeySafe() {
    const inputVal = document.getElementById('api-key-input')?.value?.trim();
    if (inputVal && inputVal.length > 12) return inputVal;

    const candidateKeys = [
        'gemini_api_key', 'wh_gemini_api_key', 'geminiApiKey',
        'GEMINI_API_KEY', 'apiKey', 'api_key', 'wh_api_key', 'geminiKey'
    ];
    for (const k of candidateKeys) {
        try {
            const v = localStorage.getItem(k);
            if (v && v.trim().length > 12) return v.trim();
        } catch (_) {}
    }
    // فحص أي مفتاح محفوظ يبدأ ببادئة Gemini القياسية
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            const v = localStorage.getItem(k) || '';
            if (/^AIza[0-9A-Za-z\-_]{25,}$/.test(v.trim())) return v.trim();
        }
    } catch (_) {}
    return '';
}

async function callGeminiGeneralSafe({ promptText, imageDataUrl = null, systemInstruction = '', jsonMode = false }) {
    const key = getGeminiApiKeySafe();
    if (!key) throw new Error('NO_API_KEY');

    const parts = [];
    if (promptText) parts.push({ text: promptText });
    if (imageDataUrl && String(imageDataUrl).startsWith('data:')) {
        const commaIdx = imageDataUrl.indexOf(',');
        if (commaIdx !== -1) {
            const header = imageDataUrl.slice(0, commaIdx);
            const base64 = imageDataUrl.slice(commaIdx + 1);
            const mimeMatch = header.match(/data:([^;]+);/);
            parts.push({
                inlineData: {
                    mimeType: mimeMatch ? mimeMatch[1] : 'image/jpeg',
                    data: base64
                }
            });
        }
    }

    const body = {
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: jsonMode ? 0.15 : 0.45 }
    };
    if (systemInstruction) {
        body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }
    if (jsonMode) {
        body.generationConfig.responseMimeType = 'application/json';
    }

    const models = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash'];
    let lastErr = null;

    for (const model of models) {
        try {
            const res = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body)
                }
            );
            const data = await res.json();
            if (!res.ok) {
                lastErr = new Error(data?.error?.message || `HTTP ${res.status}`);
                continue;
            }
            const outText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
            if (outText) return outText;
        } catch (err) {
            lastErr = err;
        }
    }
    throw lastErr || new Error('تعذر الاتصال بخدمة الذكاء الاصطناعي');
}

async function compressFileForVisionSafe(file, maxDim = 960, quality = 0.78) {
    if (typeof compressImageToDataUrl === 'function') {
        try {
            const d = await compressImageToDataUrl(file, maxDim, quality);
            if (d) return d;
        } catch (_) {}
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة'));
        reader.onload = () => {
            const img = new Image();
            img.onerror = () => reject(new Error('الصورة غير صالحة'));
            img.onload = () => {
                const ratio = Math.min(1, maxDim / Math.max(img.width, img.height));
                const w = Math.max(1, Math.round(img.width * ratio));
                const h = Math.max(1, Math.round(img.height * ratio));
                const c = document.createElement('canvas');
                c.width = w;
                c.height = h;
                c.getContext('2d').drawImage(img, 0, 0, w, h);
                resolve(c.toDataURL('image/jpeg', quality));
            };
            img.src = reader.result;
        };
        reader.readAsDataURL(file);
    });
}

// ------------------------------------------
// 2. تسجيل صلاحية مساعد المخزن الذكي داخل لوحة المدير
// ------------------------------------------
if (typeof PERM_LABELS !== 'undefined' && Array.isArray(PERM_LABELS)) {
    if (!PERM_LABELS.some(p => p.key === 'use_ai_copilot')) {
        PERM_LABELS.push({ key: 'use_ai_copilot', label: 'استخدام مساعد المخزن الذكي (AI)' });
    }
}

const _prevHasPerm22 = hasPerm;
hasPerm = function(key) {
    if (!currentUser) return false;
    if (currentUser.is_admin) return true;
    if (key === 'use_ai_copilot') {
        return currentUser.permissions?.use_ai_copilot === true;
    }
    return _prevHasPerm22(key);
};

// ------------------------------------------
// 3. مساعد المخزن الذكي المشترك (AI Warehouse Copilot)
// ------------------------------------------
const copilotFab = document.getElementById('copilot-fab');
const copilotFabBadge = document.getElementById('copilot-fab-badge');
const copilotSidebarBtn = document.getElementById('open-copilot-btn');
const copilotSidebarBadge = document.getElementById('copilot-unread-badge');
const copilotPanel = document.getElementById('copilot-panel');
const copilotMessagesEl = document.getElementById('copilot-messages');
const copilotTypingEl = document.getElementById('copilot-typing');
const copilotForm = document.getElementById('copilot-form');
const copilotInput = document.getElementById('copilot-input');
const copilotSendBtn = document.getElementById('copilot-send-btn');
const copilotAskAiCb = document.getElementById('copilot-ask-ai-cb');
const copilotClearBtn = document.getElementById('copilot-clear-btn');
const copilotStorageHint = document.getElementById('copilot-storage-hint');

let copilotMessages = [];
let copilotTableReady = true;
let copilotChannel = null;
let copilotUnreadCount = 0;
let copilotBusy = false;
const COPILOT_LOCAL_KEY = 'wh_copilot_messages_fallback_v1';

function updateCopilotUnreadBadges() {
    const show = copilotUnreadCount > 0;
    const text = copilotUnreadCount > 99 ? '99+' : String(copilotUnreadCount);
    if (copilotFabBadge) {
        copilotFabBadge.textContent = text;
        copilotFabBadge.classList.toggle('hidden', !show);
    }
    if (copilotSidebarBadge) {
        copilotSidebarBadge.textContent = text;
        copilotSidebarBadge.classList.toggle('hidden', !show);
    }
    if (copilotFab) copilotFab.classList.toggle('has-unread', show);
}

function applyCopilotPermissionUI() {
    const allowed = hasPerm('use_ai_copilot');
    copilotFab?.classList.toggle('hidden', !allowed);
    copilotSidebarBtn?.classList.toggle('hidden', !allowed);
    copilotClearBtn?.classList.toggle('hidden', !currentUser?.is_admin);
    if (!allowed) {
        copilotPanel?.classList.add('hidden');
        copilotUnreadCount = 0;
        updateCopilotUnreadBadges();
    }
}

const _prevApplyPerms22 = applyPermissionsUI;
applyPermissionsUI = function() {
    _prevApplyPerms22();
    applyCopilotPermissionUI();
};

function genCopilotMsgId(prefix = 'CP') {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
}

function saveCopilotFallbackLocal() {
    try {
        localStorage.setItem(COPILOT_LOCAL_KEY, JSON.stringify(copilotMessages.slice(-120)));
    } catch (_) {}
}

function loadCopilotFallbackLocal() {
    try {
        const raw = localStorage.getItem(COPILOT_LOCAL_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
    } catch (_) {
        return [];
    }
}

function formatCopilotRichText(raw) {
    let s = escHtml(String(raw || ''));
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/`([^`]+)`/g, '<code dir="ltr">$1</code>');
    return s;
}

function renderCopilotMessages() {
    if (!copilotMessagesEl) return;
    if (!copilotMessages.length) {
        copilotMessagesEl.innerHTML = `
            <div class="empty-msg" style="padding:26px 14px;">
                <div style="font-size:2rem;margin-bottom:6px;">🤖</div>
                <strong>أهلاً بك في مساعد المخزن الذكي!</strong>
                <div class="subtitle" style="margin-top:6px;">المحادثة مشتركة وتظهر لكل الموظفين المخوّلين. اضغط أحد الأسئلة السريعة بالأعلى أو اكتب سؤالك عن أي طرد أو عميل.</div>
            </div>
        `;
        return;
    }

    const sorted = [...copilotMessages].sort((a, b) =>
        new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()
    );

    copilotMessagesEl.innerHTML = sorted.map(msg => {
        const isAi = msg.role === 'ai';
        const isMine = !isAi && currentUser && msg.sender_username && msg.sender_username === currentUser.username;
        const timeStr = msg.created_at
            ? new Date(msg.created_at).toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' })
            : '';

        return `
            <div class="cp-msg ${isAi ? 'ai' : 'user'} ${isMine ? 'mine' : ''}">
                <div class="cp-msg-head">
                    <span>${isAi ? '🤖 مساعد المخزن الذكي (AI)' : `👤 ${escHtml(msg.sender_name || 'موظف')}${msg.sender_role === 'مدير' ? ' ★' : ''}`}</span>
                    <small>${escHtml(timeStr)}</small>
                </div>
                <div class="cp-msg-body">${formatCopilotRichText(msg.content)}</div>
                ${isAi ? `
                    <div class="cp-msg-foot">
                        <button type="button" class="cp-copy-btn" data-cp-copy="${escHtml(msg.id)}">📋 نسخ الإجابة</button>
                    </div>
                ` : ''}
            </div>
        `;
    }).join('');

    copilotMessagesEl.scrollTop = copilotMessagesEl.scrollHeight;
}

function upsertCopilotMessage(msg, isIncomingLive = false) {
    if (!msg || !msg.id) return;
    if (copilotMessages.some(m => m.id === msg.id)) return;
    copilotMessages.push(msg);
    if (copilotMessages.length > 200) copilotMessages = copilotMessages.slice(-200);
    saveCopilotFallbackLocal();
    renderCopilotMessages();

    if (isIncomingLive && copilotPanel?.classList.contains('hidden')) {
        const isMine = msg.role === 'user' && currentUser && msg.sender_username === currentUser.username;
        if (!isMine && hasPerm('use_ai_copilot')) {
            copilotUnreadCount++;
            updateCopilotUnreadBadges();
        }
    }
}

async function fetchCopilotMessages() {
    if (!copilotTableReady) {
        copilotMessages = loadCopilotFallbackLocal();
        renderCopilotMessages();
        return;
    }
    try {
        const { data, error } = await supabaseClient
            .from('copilot_messages')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(120);

        if (error) {
            if (error.code === '42P01' || String(error.message || '').includes('copilot_messages')) {
                copilotTableReady = false;
                if (copilotStorageHint) copilotStorageHint.textContent = 'مؤقت (شغّل SQL copilot_messages للحفظ الدائم)';
                copilotMessages = loadCopilotFallbackLocal();
                renderCopilotMessages();
            }
            return;
        }
        if (copilotStorageHint) copilotStorageHint.textContent = '';
        copilotMessages = (data || []).reverse();
        saveCopilotFallbackLocal();
        renderCopilotMessages();
    } catch (_) {
        copilotMessages = loadCopilotFallbackLocal();
        renderCopilotMessages();
    }
}

async function persistCopilotMessage(msg) {
    upsertCopilotMessage(msg, false);
    if (copilotChannel) {
        copilotChannel.send({ type: 'broadcast', event: 'new_msg', payload: msg }).catch(() => {});
    }
    if (copilotTableReady) {
        const { error } = await supabaseClient.from('copilot_messages').insert([msg]);
        if (error && (error.code === '42P01' || String(error.message || '').includes('copilot_messages'))) {
            copilotTableReady = false;
            if (copilotStorageHint) copilotStorageHint.textContent = 'مؤقت (شغّل SQL copilot_messages للحفظ الدائم)';
        }
    }
}

function setupCopilotRealtime() {
    if (copilotChannel || typeof supabaseClient === 'undefined' || !supabaseClient) return;
    copilotChannel = supabaseClient.channel('warehouse-copilot-live-v1', {
        config: { broadcast: { self: false } }
    });
    copilotChannel
        .on('broadcast', { event: 'new_msg' }, ({ payload }) => {
            if (payload && payload.id) upsertCopilotMessage(payload, true);
        })
        .on('broadcast', { event: 'clear_all' }, () => {
            copilotMessages = [];
            saveCopilotFallbackLocal();
            renderCopilotMessages();
        })
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'copilot_messages' }, ({ new: row }) => {
            if (row && row.id) upsertCopilotMessage(row, true);
        })
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'copilot_messages' }, () => {
            fetchCopilotMessages();
        })
        .subscribe();
}

// بناء ملخص حي ودقيق لبيانات المخزن يقرأه المساعد قبل كل رد
function buildWarehouseContextForCopilot() {
    const safeShip = Array.isArray(shipments) ? shipments : [];
    const safeArch = Array.isArray(archive) ? archive : [];
    const safeFailed = Array.isArray(failedQueue) ? failedQueue : [];
    const totals = typeof calculateUniqueTotals === 'function' ? calculateUniqueTotals(safeShip) : { totalWeight: 0, totalCbm: 0 };
    const occupiedShelves = [...new Set(safeShip.map(s => s.shelf_id).filter(Boolean))];
    const totalShelves = Array.isArray(ALL_SHELVES) ? ALL_SHELVES.length : 49;
    const emptyShelves = Array.isArray(ALL_SHELVES) ? ALL_SHELVES.filter(sh => !occupiedShelves.includes(sh)) : [];

    const agingItems = safeShip.filter(s => typeof isAging === 'function' && isAging(s.created_at));
    const anomalyItems = safeShip.filter(s => typeof detectShipmentAnomalies === 'function' && detectShipmentAnomalies(s).length > 0);
    const seaOver02 = safeShip.filter(s => String(s.shipping_type || '').includes('بحر') && Number(s.cbm || 0) > 0.2);

    const agingByClient = new Map();
    agingItems.forEach(s => {
        const key = `${s.client_name || 'بدون اسم'}${s.client_code ? ` (${s.client_code})` : ''}`;
        agingByClient.set(key, (agingByClient.get(key) || 0) + 1);
    });
    const topAgingClients = [...agingByClient.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([k, c]) => `${k}: ${c} طرد متأخر`);

    const todayStr = new Date().toISOString().slice(0, 10);
    const deliveredToday = safeArch.filter(a => String(a.delivered_at || '').slice(0, 10) === todayStr).length;
    const enteredToday = safeShip.filter(s => String(s.created_at || '').slice(0, 10) === todayStr).length;

    const rowsCompact = safeShip.slice(0, 260).map(s => {
        const days = s.created_at ? Math.floor((Date.now() - new Date(s.created_at).getTime()) / 86400000) : 0;
        const flagAging = typeof isAging === 'function' && isAging(s.created_at) ? 'متأخر' : 'عادي';
        const hasAnom = typeof detectShipmentAnomalies === 'function' && detectShipmentAnomalies(s).length > 0 ? 'تناقض' : '';
        return [
            s.pkg_code || s.tracking_number || '-',
            s.tracking_number || '-',
            s.client_name || '-',
            s.client_code || '-',
            s.shelf_id || '-',
            `${Number(s.weight_kg || 0)}kg`,
            `${Number(s.cbm || 0)}CBM`,
            s.shipping_type || '-',
            s.packaging_type || '-',
            `${days}يوم(${flagAging}${hasAnom ? '+' + hasAnom : ''})`,
            s.goods_type || '-',
            (s.notes || '').replace(/\n/g, ' ').slice(0, 60)
        ].join(' | ');
    }).join('\n');

    return `
تاريخ اليوم: ${typeof formatDateExact === 'function' ? formatDateExact(new Date().toISOString()) : todayStr}
حد التأخير المعتمد: ${typeof agingDays !== 'undefined' ? agingDays : 15} يوم
إحصائيات المخزن الحية:
- إجمالي الطرود بالمخزن الآن: ${safeShip.length} طرد
- إجمالي الوزن: ${totals.totalWeight.toFixed(2)} kg | إجمالي الحجم: ${totals.totalCbm.toFixed(4)} CBM
- الرفوف المشغولة: ${occupiedShelves.length} من ${totalShelves} | الفارغة (${emptyShelves.length}): ${emptyShelves.slice(0, 25).join(', ')}
- طرود مُدخلة اليوم: ${enteredToday} | مُسلّمة اليوم: ${deliveredToday} | إجمالي الأرشيف: ${safeArch.length}
- الطرود المتأخرة حالياً: ${agingItems.length}
- الطرود التي بها تناقضات بيانات: ${anomalyItems.length}
- الطرود البحرية التي حجمها أكبر من 0.2 CBM: ${seaOver02.length}
- صور الشحنات الفاشلة المحلية: ${safeFailed.length}
- أكثر العملاء تأخراً: ${topAgingClients.length ? topAgingClients.join(' | ') : 'لا يوجد متأخرين'}

قائمة الطرود الحالية في المخزن (${Math.min(260, safeShip.length)} من ${safeShip.length}) بالصيغة:
الرمز | التتبع | العميل | الكود | الطابق | الوزن | الحجم | الشحن | التغليف | المدة والحالة | البضاعة | ملاحظات
${rowsCompact || 'المخزن فارغ حالياً'}
`.trim();
}

// محلّل محلي احتياطي ذكي يعمل فوراً إذا لم يُضف مفتاح Gemini API
function buildLocalCopilotFallback(question) {
    const q = String(question || '').toLowerCase();
    const safeShip = Array.isArray(shipments) ? shipments : [];
    const safeArch = Array.isArray(archive) ? archive : [];

    // 1) رسالة تذكير للعميل
    if (q.includes('رسالة') || q.includes('تذكير') || q.includes('واتساب') || q.includes('صغلي')) {
        return `⚠️ *(رد سريع محلي — أضف مفتاح Gemini API في الإعدادات للتحليل الكامل)*\n\nتفضل صياغة رسالة لطيفة باللهجة العراقية:\n"السلام عليكم أستاذنا العزيز، شلونك إن شاء الله بخير 🌹\nنحب نذكّرك إن شحنتك موجودة يمنا بمخزن الوسام إكسبريس صارلها فترة، وإحنا محافظين عليها. شوكت ما يناسبك تشرفنا وتستلمها أو تدز مندوب، فقط بلغنا قبلها حتى نجهزها إلك وتكون جاهزة فوراً. تحياتنا إلك!"`;
    }

    // 2) بحري وحجم فوق رقم معين
    if (q.includes('بحر') && (q.includes('cbm') || q.includes('حجم') || q.includes('فوق') || q.includes('اكبر') || q.includes('أكبر'))) {
        const numMatch = q.match(/(\d+(?:\.\d+)?)/);
        const threshold = numMatch ? parseFloat(numMatch[1]) : 0.2;
        const found = safeShip.filter(s => String(s.shipping_type || '').includes('بحر') && Number(s.cbm || 0) > threshold);
        if (!found.length) {
            return `ما لقيت حالياً طرود **بحرية** حجمها أكبر من \`${threshold} CBM\` بالمخزن.`;
        }
        const lines = found.slice(0, 20).map(s =>
            `• \`${s.pkg_code || s.tracking_number}\` — ${s.client_name || 'بدون اسم'} | طابق **${s.shelf_id}** | \`${Number(s.cbm || 0).toFixed(4)} CBM\` | ${Number(s.weight_kg || 0)} kg`
        ).join('\n');
        return `لقيت **${found.length}** طرد بحري حجمه أكبر من \`${threshold} CBM\`:\n\n${lines}${found.length > 20 ? `\n\n...و ${found.length - 20} طرد آخر.` : ''}`;
    }

    // 3) أكثر عميل متأخر
    if (q.includes('متأخر') || q.includes('متاخر') || q.includes('أكثر عميل') || q.includes('اكثر عميل')) {
        const aging = safeShip.filter(s => typeof isAging === 'function' && isAging(s.created_at));
        if (!aging.length) return `الحمد لله، حالياً ماكو طرود متأخرة بالمخزن (حد التأخير: ${agingDays || 15} يوم).`;
        const map = new Map();
        aging.forEach(s => {
            const k = `${s.client_name || 'بدون اسم'}${s.client_code ? ` (${s.client_code})` : ''}`;
            map.set(k, (map.get(k) || 0) + 1);
        });
        const top = [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
        return `أكثر العملاء الي عدهم طرود متأخرة حالياً (المجموع ${aging.length} طرد):\n\n` +
            top.map(([k, c], i) => `${i + 1}. **${k}** — **${c}** طرد متأخر`).join('\n');
    }

    // 4) تناقضات
    if (q.includes('تناقض') || q.includes('صفر') || q.includes('خطأ') || q.includes('خلل')) {
        const anom = safeShip.filter(s => typeof detectShipmentAnomalies === 'function' && detectShipmentAnomalies(s).length > 0);
        if (!anom.length) return `ماكو أي طرود بيها تناقضات أو قياسات صفرية حالياً.`;
        return `لقيت **${anom.length}** طرد يحتاج مراجعة بيانات:\n\n` +
            anom.slice(0, 15).map(s => `• \`${s.pkg_code || s.tracking_number}\` (طابق **${s.shelf_id}**) — ${s.client_name || '-'}`).join('\n');
    }

    // 5) ملخص عام
    const totals = typeof calculateUniqueTotals === 'function' ? calculateUniqueTotals(safeShip) : { totalWeight: 0, totalCbm: 0 };
    const occ = new Set(safeShip.map(s => s.shelf_id).filter(Boolean)).size;
    const totSh = Array.isArray(ALL_SHELVES) ? ALL_SHELVES.length : 49;
    return `📊 **ملخص المخزن الحالي (رد محلي سريع):**\n• الطرود بالمخزن: **${safeShip.length}** طرد\n• الوزن الكلي: **${totals.totalWeight.toFixed(2)} kg** | الحجم: **${totals.totalCbm.toFixed(4)} CBM**\n• الرفوف المشغولة: **${occ}** من **${totSh}** (الفارغة: **${totSh - occ}**)\n• أرشيف المُسلّمة: **${safeArch.length}** طرد\n\n*(لتفعيل الإجابات الحرة والتحليل الذكي الكامل، أضف مفتاح Gemini API من «إعدادات النظام و AI».)*`;
}

async function askCopilotAI(questionText, userMsgId) {
    copilotBusy = true;
    copilotSendBtn.disabled = true;
    copilotTypingEl?.classList.remove('hidden');

    let replyContent = '';
    let usedFallback = false;

    try {
        const warehouseCtx = buildWarehouseContextForCopilot();
        const recentChat = copilotMessages.slice(-8).map(m =>
            `${m.role === 'ai' ? 'المساعد' : m.sender_name}: ${String(m.content || '').slice(0, 300)}`
        ).join('\n');

        const sysPrompt = `أنت "مساعد المخزن الذكي" لنظام شركة الوسام إكسبريس (المخزن الذكي 3D) في بغداد.
تجاوب بلطف واحترافية باللهجة العراقية المهذبة والمفهومة (أو العربية الواضحة إذا طلب المستخدم صياغة رسمية).
اعتمد حصراً على البيانات الحية المرفقة أدناه ولا تخترع أي رقم طرد أو اسم عميل أو وزن غير موجود فيها.
اذكر دائماً رمز الطرد (داخل \`...\`) واسم العميل والطابق والوزن/الحجم عند عرض أي نتائج.
اجعل إجاباتك مختصرة ومرتبة بنقاط واضحة سهلة القراءة داخل نافذة محادثة صغيرة.`;

        const userPrompt = `بيانات المخزن الفعلية الآن:\n${warehouseCtx}\n\nآخر رسائل المحادثة:\n${recentChat}\n\nسؤال الموظف الحالي (${currentUser?.display_name || 'موظف'}):\n${questionText}`;

        replyContent = await callGeminiGeneralSafe({
            promptText: userPrompt,
            systemInstruction: sysPrompt,
            jsonMode: false
        });
    } catch (err) {
        usedFallback = true;
        replyContent = buildLocalCopilotFallback(questionText);
        if (err && err.message && err.message !== 'NO_API_KEY') {
            replyContent += `\n\n*(ملاحظة تقنية: تعذر الاتصال بـ AI مؤقتاً — تم استخدام التحليل المحلي)*`;
        }
    }

    const aiMsg = {
        id: genCopilotMsgId('AI'),
        role: 'ai',
        sender_name: 'مساعد المخزن الذكي',
        sender_username: 'ai-copilot',
        sender_role: 'نظام',
        content: replyContent,
        reply_to_id: userMsgId,
        metadata: { fallback: usedFallback },
        created_at: new Date().toISOString()
    };

    copilotTypingEl?.classList.add('hidden');
    copilotBusy = false;
    copilotSendBtn.disabled = false;

    await persistCopilotMessage(aiMsg);
    logAudit('مساعد AI', {
        source: 'مساعد المخزن الذكي',
        details: `سؤال للمساعد الذكي: "${String(questionText).slice(0, 120)}"`,
        extra: { used_fallback: usedFallback }
    });
}

async function sendCopilotMessage(rawText) {
    if (!hasPerm('use_ai_copilot')) {
        showToast('ليس لديك صلاحية استخدام مساعد المخزن الذكي', 'error');
        return;
    }
    const text = String(rawText || '').trim();
    if (!text || copilotBusy) return;

    const userMsg = {
        id: genCopilotMsgId('USR'),
        role: 'user',
        sender_name: currentUser?.display_name || 'موظف',
        sender_username: currentUser?.username || '',
        sender_role: currentUser?.is_admin ? 'مدير' : 'موظف',
        content: text,
        reply_to_id: null,
        metadata: {},
        created_at: new Date().toISOString()
    };

    if (copilotInput) {
        copilotInput.value = '';
        copilotInput.style.height = 'auto';
    }

    await persistCopilotMessage(userMsg);

    if (copilotAskAiCb?.checked) {
        await askCopilotAI(text, userMsg.id);
    }
}

function toggleCopilotPanel(forceOpen = null) {
    if (!hasPerm('use_ai_copilot')) {
        showToast('ليس لديك صلاحية استخدام مساعد المخزن الذكي', 'error');
        return;
    }
    const shouldOpen = forceOpen !== null ? forceOpen : copilotPanel.classList.contains('hidden');
    copilotPanel.classList.toggle('hidden', !shouldOpen);
    if (shouldOpen) {
        copilotUnreadCount = 0;
        updateCopilotUnreadBadges();
        fetchCopilotMessages();
        setTimeout(() => copilotInput?.focus(), 100);
    }
}

copilotFab?.addEventListener('click', () => toggleCopilotPanel());
copilotSidebarBtn?.addEventListener('click', () => toggleCopilotPanel(true));
document.getElementById('close-copilot-btn')?.addEventListener('click', () => toggleCopilotPanel(false));
document.getElementById('copilot-expand-btn')?.addEventListener('click', () => copilotPanel?.classList.toggle('expanded'));
document.getElementById('copilot-refresh-btn')?.addEventListener('click', () => fetchCopilotMessages());

copilotClearBtn?.addEventListener('click', async () => {
    if (!currentUser?.is_admin) return;
    const ok = await openCustomDialog({
        title: 'مسح محادثة المساعد المشتركة',
        message: 'سيتم مسح جميع رسائل محادثة مساعد المخزن الذكي عند كل الموظفين. هل أنت متأكد؟',
        type: 'danger',
        confirmText: 'نعم، مسح الكل',
        cancelText: 'إلغاء'
    });
    if (!ok) return;

    if (copilotTableReady) {
        await supabaseClient.from('copilot_messages').delete().neq('id', '');
    }
    copilotMessages = [];
    saveCopilotFallbackLocal();
    renderCopilotMessages();
    if (copilotChannel) {
        copilotChannel.send({ type: 'broadcast', event: 'clear_all', payload: {} }).catch(() => {});
    }
    logAudit('مساعد AI', { source: 'مساعد المخزن الذكي', details: 'مسح كامل سجل محادثة المساعد الذكي بواسطة المدير' });
    showToast('تم مسح المحادثة بنجاح', 'success');
});

copilotForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    sendCopilotMessage(copilotInput?.value || '');
});

copilotInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendCopilotMessage(copilotInput.value);
    }
});

copilotInput?.addEventListener('input', () => {
    copilotInput.style.height = 'auto';
    copilotInput.style.height = Math.min(110, copilotInput.scrollHeight) + 'px';
});

document.getElementById('copilot-quick-chips')?.addEventListener('click', (e) => {
    const chip = e.target.closest('.cp-chip[data-cp-prompt]');
    if (!chip) return;
    if (copilotAskAiCb) copilotAskAiCb.checked = true;
    sendCopilotMessage(chip.dataset.cpPrompt);
});

copilotMessagesEl?.addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('button[data-cp-copy]');
    if (!copyBtn) return;
    const msg = copilotMessages.find(m => m.id === copyBtn.dataset.cpCopy);
    if (!msg) return;
    const ok = typeof copyTextReliable === 'function'
        ? await copyTextReliable(msg.content)
        : await navigator.clipboard.writeText(msg.content).then(() => true).catch(() => false);
    if (ok) showToast('تم نسخ إجابة المساعد الذكي!', 'success');
});

// ------------------------------------------
// 4. فحص حالة الكرتون تلقائياً بالرؤية الذكية (Auto Damage Check)
// ------------------------------------------
const DAMAGE_STATUS_STYLE = {
    'سليم': { cls: 'intact', icon: '✅', noteCat: 'general' },
    'تلف بسيط': { cls: 'minor', icon: '⚠️', noteCat: 'damage' },
    'مطعوج أو مفتوح': { cls: 'severe', icon: '🚨', noteCat: 'damage' },
    'علامة بلل': { cls: 'wet', icon: '💧', noteCat: 'damage' }
};

let pendingManualDamageNote = null;
let pendingEditDamageNote = null;
let lastManualPhotoFile = null;
let lastEditPhotoFile = null;

function buildDamageCaseNoteObj(assessment, sourceLabel) {
    const st = DAMAGE_STATUS_STYLE[assessment.status] || DAMAGE_STATUS_STYLE['تلف بسيط'];
    const textLines = [
        `🛡️ [فحص حالة الكرتون التلقائي - AI | ${sourceLabel}]`,
        `• التصنيف: ${st.icon} ${assessment.status}`,
        `• مستوى الثقة: ${assessment.confidence || 'متوسط'}`,
        `• الوصف البصري: ${assessment.details || 'تم فحص صورة الطرد.'}`,
        ...(assessment.recommended_action ? [`• التوصية: ${assessment.recommended_action}`] : [])
    ];
    return {
        id: 'N-DMG-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5).toUpperCase(),
        category: st.noteCat,
        text: textLines.join('\n'),
        author: currentUser?.display_name || 'النظام',
        username: currentUser?.username || '',
        created_at: new Date().toISOString(),
        meta_tag: 'ai_damage_check',
        damage_status: assessment.status
    };
}

function renderDamageResultBox(boxEl, state, assessment = null, errorMsg = '') {
    if (!boxEl) return;
    boxEl.classList.remove('hidden', 'loading', 'intact', 'minor', 'severe', 'wet');

    if (state === 'loading') {
        boxEl.classList.add('loading');
        boxEl.innerHTML = '🤖 جاري فحص حالة الكرتون بالرؤية الذكية...';
        return;
    }
    if (state === 'error') {
        boxEl.classList.add('minor');
        boxEl.innerHTML = `⚠️ تعذر الفحص التلقائي: ${escHtml(errorMsg || 'تأكد من ضبط مفتاح Gemini API في الإعدادات.')}`;
        return;
    }
    if (!assessment) {
        boxEl.classList.add('hidden');
        return;
    }
    const st = DAMAGE_STATUS_STYLE[assessment.status] || DAMAGE_STATUS_STYLE['تلف بسيط'];
    boxEl.classList.add(st.cls);
    boxEl.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">
            <strong>${st.icon} نتيجة الفحص: ${escHtml(assessment.status)}</strong>
            <span class="damage-badge-pill ${st.cls}">ثقة: ${escHtml(assessment.confidence || 'متوسط')}</span>
        </div>
        <div>${escHtml(assessment.details || '')}</div>
        ${assessment.recommended_action ? `<small><strong>التوصية:</strong> ${escHtml(assessment.recommended_action)}</small>` : ''}
        <small style="opacity:0.85;">✓ سيتم توثيق هذا التقييم تلقائياً في سجل الملاحظات المتسلسل.</small>
    `;
}

async function analyzeCartonDamageAI(imageDataUrl) {
    const prompt = `افحص صورة الطرد/الكرتون/الكيس الظاهر بعناية وحدد حالته الخارجية فقط.
صنّف الحالة إلى واحدة فقط من هذه الخيارات الأربع بالضبط:
1. "سليم" (لا يوجد تلف أو بلل أو طعج واضح)
2. "تلف بسيط" (خدش، شق خفيف، أو انبعاج بسيط في زاوية دون انكشاف المحتوى)
3. "مطعوج أو مفتوح" (انبعاج قوي، كرتون مكسور/ممزق، أو شريط لاصق مفتوح)
4. "علامة بلل" (بقع ماء أو رطوبة أو آثار سوائل على التغليف)

أجب بصيغة JSON فقط بهذا الشكل:
{
  "status": "سليم | تلف بسيط | مطعوج أو مفتوح | علامة بلل",
  "confidence": "مرتفع | متوسط | منخفض",
  "details": "وصف دقيق ومختصر بالعربية لما يظهر في الصورة (سطر أو سطرين)",
  "recommended_action": "توصية عملية مختصرة بالعربية (مثل: يُنصح بالفتح أمام العميل عند التسليم أو التخزين بمكان جاف)"
}`;

    const raw = await callGeminiGeneralSafe({
        promptText: prompt,
        imageDataUrl,
        jsonMode: true
    });

    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : raw);
    const allowed = ['سليم', 'تلف بسيط', 'مطعوج أو مفتوح', 'علامة بلل'];
    const normalizedStatus = allowed.includes(parsed.status)
        ? parsed.status
        : (String(parsed.status || '').includes('بلل') ? 'علامة بلل'
            : (String(parsed.status || '').includes('مطعوج') || String(parsed.status || '').includes('مفتوح')) ? 'مطعوج أو مفتوح'
            : String(parsed.status || '').includes('بسيط') ? 'تلف بسيط' : 'سليم');

    return {
        status: normalizedStatus,
        confidence: parsed.confidence || 'متوسط',
        details: String(parsed.details || 'تم الفحص البصري للصورة.').trim(),
        recommended_action: String(parsed.recommended_action || '').trim()
    };
}

async function appendDamageNoteToShipment(shipId, noteObj) {
    const item = shipments.find(s => s.id === shipId) || archive.find(a => a.id === shipId);
    if (!item || !noteObj) return false;

    const updatedNotes = [...(Array.isArray(item.case_notes) ? item.case_notes : []), noteObj];
    const { error } = await supabaseClient
        .from('shipments')
        .update({ case_notes: updatedNotes })
        .eq('id', shipId);

    if (error) {
        console.warn('Could not save damage note to case_notes:', error.message);
        return false;
    }

    item.case_notes = updatedNotes;
    await logAudit('فحص تلف', {
        tracking_number: item.tracking_number,
        pkg_code: item.pkg_code,
        client_name: item.client_name,
        client_code: item.client_code,
        to_shelf: item.shelf_id,
        source: 'فحص حالة الكرتون التلقائي (AI)',
        details: `تصنيف حالة الكرتون: ${noteObj.damage_status} — ${noteObj.text.replace(/\n/g, ' | ')}`,
        extra: { damage_status: noteObj.damage_status, note_id: noteObj.id }
    });
    return true;
}

// ربط نموذج الإضافة اليدوية (#m-photo-input)
async function runManualDamageCheck(file) {
    const box = document.getElementById('m-damage-check-result');
    renderDamageResultBox(box, 'loading');
    try {
        const dataUrl = await compressFileForVisionSafe(file, 960, 0.78);
        const assessment = await analyzeCartonDamageAI(dataUrl);
        pendingManualDamageNote = buildDamageCaseNoteObj(assessment, 'عند الإدخال');
        renderDamageResultBox(box, 'ok', assessment);
        showToast(`🛡️ نتيجة فحص الكرتون: ${assessment.status}`, assessment.status === 'سليم' ? 'success' : 'warning');
    } catch (err) {
        pendingManualDamageNote = null;
        renderDamageResultBox(box, 'error', null, err.message === 'NO_API_KEY' ? 'أضف مفتاح Gemini API من الإعدادات لتفعيل الفحص التلقائي.' : err.message);
    }
}

document.getElementById('m-photo-input')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0] || null;
    lastManualPhotoFile = file;
    pendingManualDamageNote = null;
    const runBtn = document.getElementById('m-damage-check-btn');
    const resBox = document.getElementById('m-damage-check-result');
    runBtn?.classList.toggle('hidden', !file);
    if (!file) {
        resBox?.classList.add('hidden');
        return;
    }
    if (document.getElementById('m-damage-check-toggle')?.checked) {
        runManualDamageCheck(file);
    }
});

document.getElementById('m-damage-check-btn')?.addEventListener('click', () => {
    if (lastManualPhotoFile) runManualDamageCheck(lastManualPhotoFile);
});

// حقن ملاحظة فحص الكرتون تلقائياً داخل سجل الملاحظات عند حفظ الشحنة الجديدة
const _prevSaveForDamage22 = saveShipmentToDB;
saveShipmentToDB = async function(record) {
    const pendingNote = pendingManualDamageNote;
    if (pendingNote && record && typeof record === 'object') {
        record.case_notes = [...(Array.isArray(record.case_notes) ? record.case_notes : []), pendingNote];
    }
    const res = await _prevSaveForDamage22(record);
    if (res?.ok && pendingNote) {
        pendingManualDamageNote = null;
        lastManualPhotoFile = null;
        document.getElementById('m-damage-check-result')?.classList.add('hidden');
        document.getElementById('m-damage-check-btn')?.classList.add('hidden');
        await logAudit('فحص تلف', {
            tracking_number: record.tracking_number,
            pkg_code: record.pkg_code,
            client_name: record.client_name,
            client_code: record.client_code,
            to_shelf: record.shelf_id,
            source: 'فحص حالة الكرتون التلقائي (عند الإدخال)',
            details: `توثيق حالة الكرتون: ${pendingNote.damage_status} في سجل الملاحظات المتسلسل`,
            extra: { damage_status: pendingNote.damage_status, note_id: pendingNote.id }
        });
    }
    return res;
};

// ربط نافذة تعديل الشحنة (#edit-photo-input)
async function runEditDamageCheck(file) {
    const box = document.getElementById('edit-damage-check-result');
    renderDamageResultBox(box, 'loading');
    try {
        const dataUrl = await compressFileForVisionSafe(file, 960, 0.78);
        const assessment = await analyzeCartonDamageAI(dataUrl);
        pendingEditDamageNote = buildDamageCaseNoteObj(assessment, 'عند التعديل');
        renderDamageResultBox(box, 'ok', assessment);
        showToast(`🛡️ نتيجة فحص الكرتون: ${assessment.status}`, assessment.status === 'سليم' ? 'success' : 'warning');
    } catch (err) {
        pendingEditDamageNote = null;
        renderDamageResultBox(box, 'error', null, err.message === 'NO_API_KEY' ? 'أضف مفتاح Gemini API من الإعدادات لتفعيل الفحص التلقائي.' : err.message);
    }
}

document.getElementById('edit-photo-input')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0] || null;
    lastEditPhotoFile = file;
    pendingEditDamageNote = null;
    const runBtn = document.getElementById('edit-damage-check-btn');
    const resBox = document.getElementById('edit-damage-check-result');
    runBtn?.classList.toggle('hidden', !file);
    if (!file) {
        resBox?.classList.add('hidden');
        return;
    }
    if (document.getElementById('edit-damage-check-toggle')?.checked) {
        runEditDamageCheck(file);
    }
});

document.getElementById('edit-damage-check-btn')?.addEventListener('click', () => {
    if (lastEditPhotoFile) runEditDamageCheck(lastEditPhotoFile);
});

document.getElementById('edit-shipment-form')?.addEventListener('submit', () => {
    const shipId = document.getElementById('edit-id')?.value;
    const noteToSave = pendingEditDamageNote;
    if (shipId && noteToSave) {
        pendingEditDamageNote = null;
        lastEditPhotoFile = null;
        setTimeout(async () => {
            await appendDamageNoteToShipment(shipId, noteToSave);
            await fetchAllData();
        }, 650);
    }
});

const _prevOpenEdit22 = openEditShipmentModal;
openEditShipmentModal = function(item) {
    pendingEditDamageNote = null;
    lastEditPhotoFile = null;
    document.getElementById('edit-damage-check-result')?.classList.add('hidden');
    document.getElementById('edit-damage-check-btn')?.classList.add('hidden');
    _prevOpenEdit22(item);
};

// زر فحص حالة الكرتون مباشرة داخل «التفاصيل الدقيقة» للصور المرفقة مسبقاً
const _prevOpenForensic22 = openShipmentForensic;
openShipmentForensic = function(shipId, opts = {}) {
    _prevOpenForensic22(shipId, opts);
    const item = shipments.find(s => s.id === shipId) || archive.find(a => a.id === shipId);
    if (!item || !item.photo_url) return;

    const photoImg = forensicBody?.querySelector('img[data-zoom-photo]');
    const secTitle = photoImg?.closest('.forensic-section')?.querySelector('.forensic-section-title');
    if (secTitle && !secTitle.querySelector('[data-run-damage-check]')) {
        const lastDmg = Array.isArray(item.case_notes)
            ? [...item.case_notes].reverse().find(n => n.meta_tag === 'ai_damage_check')
            : null;
        const wrap = document.createElement('div');
        wrap.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;';
        if (lastDmg) {
            const st = DAMAGE_STATUS_STYLE[lastDmg.damage_status] || DAMAGE_STATUS_STYLE['تلف بسيط'];
            const pill = document.createElement('span');
            pill.className = `damage-badge-pill ${st.cls}`;
            pill.textContent = `${st.icon} آخر فحص: ${lastDmg.damage_status}`;
            wrap.appendChild(pill);
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-damage-run';
        btn.dataset.runDamageCheck = shipId;
        btn.textContent = '🛡️ فحص حالة الكرتون (AI)';
        wrap.appendChild(btn);
        secTitle.appendChild(wrap);
    }
};

forensicBody?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-run-damage-check]');
    if (!btn) return;
    const shipId = btn.dataset.runDamageCheck;
    const item = shipments.find(s => s.id === shipId) || archive.find(a => a.id === shipId);
    if (!item || !item.photo_url) return;

    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '⏳ جاري الفحص...';
    try {
        const assessment = await analyzeCartonDamageAI(item.photo_url);
        const noteObj = buildDamageCaseNoteObj(assessment, 'من التفاصيل الدقيقة');
        const saved = await appendDamageNoteToShipment(shipId, noteObj);
        showToast(
            saved
                ? `🛡️ نتيجة الفحص: ${assessment.status} — تم التوثيق في سجل الملاحظات!`
                : `🛡️ نتيجة الفحص: ${assessment.status}`,
            assessment.status === 'سليم' ? 'success' : 'warning'
        );
        await fetchAllData();
        openShipmentForensic(shipId, { keepStack: true });
    } catch (err) {
        btn.disabled = false;
        btn.textContent = origText;
        showToast(err.message === 'NO_API_KEY' ? 'أضف مفتاح Gemini API في الإعدادات أولاً' : `تعذر الفحص: ${err.message}`, 'error');
    }
});

// إغلاق نافذة المساعد بزر Esc إذا لم تكن هناك نافذة أعلى منها مفتوحة
window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !copilotPanel || copilotPanel.classList.contains('hidden')) return;
    if (typeof dialogModal !== 'undefined' && !dialogModal.classList.contains('hidden')) return;
    if (typeof photoViewerModal !== 'undefined' && !photoViewerModal.classList.contains('hidden')) return;
    if (typeof forensicModal !== 'undefined' && !forensicModal.classList.contains('hidden')) return;
    if (typeof emergencyModal !== 'undefined' && !emergencyModal.classList.contains('hidden')) return;
    toggleCopilotPanel(false);
});

// التهيئة الآمنة عند بدء النظام
(function bootCopilotWhenReady(attempt = 0) {
    if (typeof currentUser !== 'undefined' && currentUser) {
        applyCopilotPermissionUI();
        setupCopilotRealtime();
        if (hasPerm('use_ai_copilot')) fetchCopilotMessages();
    } else if (attempt < 40) {
        setTimeout(() => bootCopilotWhenReady(attempt + 1), 350);
    }
})();
// ==========================================
// 22-B. ترقية مساعد المخزن الذكي إلى AI حقيقي مخصص حصراً للمخزن
//       (عربي + عراقي + إنكليزي + أي لغة | اكتشاف شامل للمفتاح والموديلات | ذاكرة محادثة)
// ==========================================
let cp22b_cachedModel = '';
let cp22b_lastKeyHash = '';
let cp22b_lastFailedQuestion = '';

function cp22b_simpleHash(str) {
    let h = 0;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
        h = ((h << 5) - h) + s.charCodeAt(i);
        h |= 0;
    }
    return String(h);
}

// فحص شامل لجميع الأماكن المحتملة لوجود مفتاح Gemini API
getGeminiApiKeySafe = function() {
    const keyRegex = /AIza[0-9A-Za-z\-_]{25,}/;

    // 1. حقل الإدخال داخل نافذة الإعدادات
    const inputVal = document.getElementById('api-key-input')?.value?.trim() || '';
    const mInput = inputVal.match(keyRegex);
    if (mInput) return mInput[0];

    // 2. المتغيرات العامة أو متغيرات الملف الأصلية (إن وُجدت)
    const probeGetters = [
        () => (typeof geminiApiKey !== 'undefined' ? geminiApiKey : ''),
        () => (typeof GEMINI_API_KEY !== 'undefined' ? GEMINI_API_KEY : ''),
        () => (typeof geminiKey !== 'undefined' ? geminiKey : ''),
        () => (typeof apiKey !== 'undefined' ? apiKey : ''),
        () => (typeof API_KEY !== 'undefined' ? API_KEY : ''),
        () => (typeof settings !== 'undefined' ? (settings?.gemini_api_key || settings?.apiKey || '') : ''),
        () => (typeof appSettings !== 'undefined' ? (appSettings?.gemini_api_key || appSettings?.apiKey || '') : '')
    ];
    for (const fn of probeGetters) {
        try {
            const raw = String(fn() || '');
            const m = raw.match(keyRegex);
            if (m) return m[0];
        } catch (_) {}
    }

    // 3. مسح كامل localStorage و sessionStorage (يدعم القيم النصية وكائنات JSON)
    for (const store of [localStorage, sessionStorage]) {
        try {
            for (let i = 0; i < store.length; i++) {
                const k = store.key(i);
                const val = String(store.getItem(k) || '');
                const m = val.match(keyRegex);
                if (m) return m[0];
            }
        } catch (_) {}
    }

    return '';
};

// حفظ احتياطي وتحديث مؤشر الاتصال فوراً عند حفظ الإعدادات
document.getElementById('save-settings-btn')?.addEventListener('click', () => {
    const val = document.getElementById('api-key-input')?.value?.trim() || '';
    if (/AIza[0-9A-Za-z\-_]{25,}/.test(val)) {
        try { localStorage.setItem('wh_gemini_api_key', val); } catch (_) {}
        cp22b_cachedModel = '';
    }
    setTimeout(cp22b_updateStatusUI, 120);
}, true);

function cp22b_updateStatusUI() {
    const sub = document.getElementById('copilot-subtitle');
    if (!sub) return;
    const key = getGeminiApiKeySafe();
    if (key) {
        sub.textContent = '🟢 AI حقيقي متصل — يجيب بالعربي والعراقي والإنكليزي وأي لغة';
        sub.style.color = '#bbf7d0';
    } else {
        sub.textContent = '🔴 لا يوجد مفتاح Gemini API محفوظ على هذا الرابط — أضفه من الإعدادات';
        sub.style.color = '#fecaca';
    }
}

// جلب قائمة موديلات Gemini المتاحة فعلياً لهذا المفتاح تلقائياً
async function cp22b_discoverModels(key) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
        const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
            { signal: ctrl.signal }
        );
        clearTimeout(timer);
        if (!res.ok) return [];
        const data = await res.json();
        const models = (data?.models || [])
            .filter(m =>
                Array.isArray(m.supportedGenerationMethods) &&
                m.supportedGenerationMethods.includes('generateContent') &&
                /gemini/i.test(m.name || '') &&
                !/(embedding|imagen|tts|audio|aqa|veo|learnlm|robotics|computer-use)/i.test(m.name || '')
            )
            .map(m => String(m.name).replace(/^models\//, ''));

        const scoreModel = (name) => {
            let s = 0;
            if (/flash/i.test(name)) s += 50;
            if (/lite/i.test(name)) s -= 5;
            if (/3\.|3-/.test(name)) s += 30;
            else if (/2\.5/.test(name)) s += 25;
            else if (/2\.0/.test(name)) s += 15;
            else if (/1\.5/.test(name)) s += 5;
            if (/preview|exp/i.test(name)) s -= 8;
            return s;
        };

        return [...new Set(models)].sort((a, b) => scoreModel(b) - scoreModel(a)).slice(0, 6);
    } catch (_) {
        clearTimeout(timer);
        return [];
    }
}

// محرك اتصال موحّد مع Gemini يدعم المحادثة متعددة الأدوار، الصور، والمهلة الزمنية
callGeminiGeneralSafe = async function({
    promptText = '',
    imageDataUrl = null,
    systemInstruction = '',
    jsonMode = false,
    contentsHistory = null
}) {
    const key = getGeminiApiKeySafe();
    if (!key) throw new Error('NO_API_KEY');

    const keyHash = cp22b_simpleHash(key);
    if (keyHash !== cp22b_lastKeyHash) {
        cp22b_cachedModel = '';
        cp22b_lastKeyHash = keyHash;
    }

    let contents = [];
    if (Array.isArray(contentsHistory) && contentsHistory.length) {
        contents = contentsHistory;
    } else {
        const parts = [];
        if (promptText) parts.push({ text: promptText });
        if (imageDataUrl && String(imageDataUrl).startsWith('data:')) {
            const commaIdx = imageDataUrl.indexOf(',');
            if (commaIdx !== -1) {
                const header = imageDataUrl.slice(0, commaIdx);
                const base64 = imageDataUrl.slice(commaIdx + 1);
                const mimeMatch = header.match(/data:([^;]+);/);
                parts.push({
                    inlineData: { mimeType: mimeMatch ? mimeMatch[1] : 'image/jpeg', data: base64 }
                });
            }
        }
        contents = [{ role: 'user', parts }];
    }

    const body = {
        contents,
        generationConfig: {
            temperature: jsonMode ? 0.15 : 0.35,
            maxOutputTokens: jsonMode ? 1200 : 2048
        }
    };
    if (systemInstruction) {
        body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }
    if (jsonMode) {
        body.generationConfig.responseMimeType = 'application/json';
    }

    const tryModels = async (modelList) => {
        let lastErr = null;
        for (const model of modelList) {
            if (!model) continue;
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 25000);
            try {
                const res = await fetch(
                    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(body),
                        signal: ctrl.signal
                    }
                );
                clearTimeout(timer);
                const data = await res.json().catch(() => ({}));

                if (!res.ok) {
                    const errMsg = String(data?.error?.message || `HTTP ${res.status}`);
                    const errStatus = String(data?.error?.status || '');
                    // إيقاف المحاولة فوراً إذا كان الخطأ من المفتاح نفسه أو الحصة
                    if (res.status === 401 || res.status === 403 || /API_KEY_INVALID|API key not valid/i.test(errMsg + errStatus)) {
                        const e = new Error('INVALID_KEY: مفتاح Gemini API غير صالح أو تم إلغاؤه.');
                        e.fatal = true;
                        throw e;
                    }
                    if (res.status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(errMsg + errStatus)) {
                        const e = new Error('QUOTA_EXCEEDED: تم تجاوز حد الطلبات المؤقت لمفتاح Gemini API، انتظر دقيقة وجرّب مجدداً.');
                        e.fatal = true;
                        throw e;
                    }
                    lastErr = new Error(`${model}: ${errMsg}`);
                    continue;
                }

                const cand = data?.candidates?.[0];
                const outText = cand?.content?.parts?.map(p => p.text || '').join('').trim();
                if (outText) {
                    cp22b_cachedModel = model;
                    return outText;
                }
                if (cand?.finishReason) {
                    lastErr = new Error(`توقف الرد (${cand.finishReason})`);
                }
            } catch (err) {
                clearTimeout(timer);
                if (err?.fatal) throw err;
                lastErr = err?.name === 'AbortError'
                    ? new Error('انتهت مهلة انتظار رد الذكاء الاصطناعي (25 ثانية).')
                    : err;
            }
        }
        throw lastErr || new Error('NO_WORKING_MODEL');
    };

    const initialCandidates = [...new Set([
        cp22b_cachedModel,
        'gemini-2.5-flash',
        'gemini-2.0-flash',
        'gemini-1.5-flash'
    ].filter(Boolean))];

    try {
        return await tryModels(initialCandidates);
    } catch (firstErr) {
        if (firstErr?.fatal) throw firstErr;
        // اكتشاف تلقائي لأحدث الموديلات المتاحة على هذا المفتاح
        const discovered = await cp22b_discoverModels(key);
        const remaining = discovered.filter(m => !initialCandidates.includes(m));
        if (!remaining.length) throw firstErr;
        return await tryModels(remaining);
    }
};

// تنسيق أفضل لرسائل الذكاء الاصطناعي (عريض، مائل، كود، نقاط)
formatCopilotRichText = function(raw) {
    let s = escHtml(String(raw || ''));
    s = s.replace(/^(\s*)[*-]\s+/gm, '$1• ');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/`([^`\n]+)`/g, '<code dir="ltr">$1</code>');
    s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    return s;
};

// استخراج كلمات مفتاحية مفيدة من سؤال المستخدم للبحث في الأرشيف وسجل الحركات
function cp22b_extractKeywords(q) {
    const stop = new Set([
        'شنو', 'شلون', 'شكد', 'منو', 'وين', 'يمتى', 'ليش', 'اكو', 'ماكو', 'عندنا', 'عندي', 'لدي',
        'ماذا', 'توجد', 'يوجد', 'كم', 'ماهي', 'ماهو', 'ممكن', 'اريد', 'اعطني', 'انطيني', 'صغلي',
        'كل', 'جميع', 'في', 'من', 'على', 'الى', 'إلى', 'عن', 'هذا', 'هذه', 'الي', 'اللي',
        'شحنة', 'شحنات', 'طرد', 'طرود', 'عميل', 'زبون', 'المخزن', 'مخزن', 'المستودع', 'الرف', 'رفوف',
        'what', 'which', 'where', 'when', 'who', 'how', 'show', 'give', 'list', 'find', 'the', 'and',
        'for', 'are', 'with', 'all', 'my', 'our', 'have', 'has', 'shipment', 'shipments', 'package',
        'packages', 'parcel', 'client', 'warehouse', 'shelf', 'shelves', 'please', 'about', 'from'
    ]);
    return String(q || '')
        .replace(/[؟?!.,،:؛()"'«»]/g, ' ')
        .split(/\s+/)
        .map(t => t.trim().toLowerCase())
        .filter(t => t.length >= 2 && !stop.has(t))
        .slice(0, 8);
}

function cp22b_shelfLevel(shelfId) {
    const m = String(shelfId || '').match(/(\d+)\s*$/);
    return m ? parseInt(m[1], 10) : 0;
}

// بناء لقطة شاملة ودقيقة لكل بيانات المخزن الفعلية وقت السؤال
buildWarehouseContextForCopilot = function(questionText = '') {
    const safeShip = Array.isArray(shipments) ? shipments : [];
    const safeArch = Array.isArray(archive) ? archive : [];
    const safeAudit = Array.isArray(auditLogs) ? auditLogs : [];
    const safeFailed = Array.isArray(failedQueue) ? failedQueue : [];

    const totals = typeof calculateUniqueTotals === 'function'
        ? calculateUniqueTotals(safeShip)
        : { uniqueCount: safeShip.length, totalWeight: 0, totalCbm: 0 };
    const archTotals = typeof calculateUniqueTotals === 'function'
        ? calculateUniqueTotals(safeArch)
        : { uniqueCount: safeArch.length, totalWeight: 0, totalCbm: 0 };

    const allShelves = Array.isArray(ALL_SHELVES) ? ALL_SHELVES : [];
    const occupiedShelves = [...new Set(safeShip.map(s => s.shelf_id).filter(Boolean))];
    const emptyShelves = allShelves.filter(sh => !occupiedShelves.includes(sh));

    const daysInWh = (iso) => iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)) : 0;
    const isOld = (s) => typeof isAging === 'function' && isAging(s.created_at);
    const fmtRow = (s, isArch = false) => {
        const room = (typeof shelfRegistry !== 'undefined' && shelfRegistry.get(s.shelf_id)?.room) || '';
        const anomList = (!isArch && typeof detectShipmentAnomalies === 'function') ? detectShipmentAnomalies(s) : [];
        const flags = [
            !isArch && isOld(s) ? 'متأخر' : '',
            anomList.length ? `تناقض(${anomList.map(a => a.title).join(';')})` : '',
            s.packaging_type === 'راجع' || String(s.notes || '').includes('راجع') ? 'راجع' : '',
            String(s.tracking_number || '').startsWith('UNKNOWN-') ? 'غيرمعلوم' : ''
        ].filter(Boolean).join(',');
        return [
            s.pkg_code || s.tracking_number || '-',
            s.tracking_number || '-',
            s.client_name || '-',
            s.client_code || '-',
            `${s.shelf_id || '-'}${room ? `(${room})` : ''}`,
            `${Number(s.weight_kg || 0).toFixed(2)}kg`,
            `${Number(s.cbm || 0).toFixed(4)}CBM`,
            s.pkg_sequence || '1/1',
            s.shipping_type || '-',
            s.packaging_type || '-',
            s.goods_type || '-',
            isArch ? `سُلّم:${String(s.delivered_at || '').slice(0, 10)}` : `${daysInWh(s.created_at)}يوم`,
            flags || 'عادي',
            String(s.notes || '').replace(/\s+/g, ' ').slice(0, 70)
        ].join(' | ');
    };

    // تصنيفات سريعة دقيقة لمنع أخطاء الترتيب والعدّ
    const topHeavy = [...safeShip].sort((a, b) => Number(b.weight_kg || 0) - Number(a.weight_kg || 0)).slice(0, 10);
    const topCbm = [...safeShip].sort((a, b) => Number(b.cbm || 0) - Number(a.cbm || 0)).slice(0, 10);
    const topOldest = [...safeShip].sort((a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()).slice(0, 10);
    const highLevelItems = safeShip.filter(s => cp22b_shelfLevel(s.shelf_id) >= 3);
    const agingItems = safeShip.filter(isOld);
    const anomalyItems = typeof detectShipmentAnomalies === 'function'
        ? safeShip.filter(s => detectShipmentAnomalies(s).length > 0)
        : [];
    const returnedItems = safeShip.filter(s => s.packaging_type === 'راجع' || String(s.notes || '').includes('راجع'));
    const unknownItems = safeShip.filter(s => String(s.tracking_number || '').startsWith('UNKNOWN-') || String(s.notes || '').includes('غير معلوم'));

    // الشحنات المجزّأة / الناقصة
    const byTrk = new Map();
    safeShip.forEach(s => {
        const k = String(s.tracking_number || '').trim().toUpperCase();
        if (!k) return;
        if (!byTrk.has(k)) byTrk.set(k, []);
        byTrk.get(k).push(s);
    });
    const partialLines = [];
    byTrk.forEach((arr, trk) => {
        const expected = Math.max(...arr.map(x => Number(x.pkg_total || 1)));
        if (expected > 1 && arr.length < expected) {
            partialLines.push(`${trk} (${arr[0].client_name || '-'}): موجود ${arr.length} من ${expected} على الرفوف [${[...new Set(arr.map(x => x.shelf_id))].join(',')}]`);
        }
    });

    // ملخص العملاء النشطين (أعلى 25)
    const cMap = new Map();
    safeShip.forEach(s => {
        const k = `${s.client_name || 'بدون اسم'} (${s.client_code || '-'})`;
        if (!cMap.has(k)) cMap.set(k, { count: 0, w: 0, c: 0, aging: 0, shelves: new Set() });
        const o = cMap.get(k);
        o.count++;
        o.w += Number(s.weight_kg || 0);
        o.c += Number(s.cbm || 0);
        if (isOld(s)) o.aging++;
        if (s.shelf_id) o.shelves.add(s.shelf_id);
    });
    const topClientsStr = [...cMap.entries()]
        .sort((a, b) => b[1].count - a[1].count || b[1].w - a[1].w)
        .slice(0, 25)
        .map(([k, v]) => `${k}: ${v.count} طرد | ${v.w.toFixed(2)}kg | ${v.c.toFixed(4)}CBM | متأخر:${v.aging} | رفوف:[${[...v.shelves].join(',')}]`)
        .join('\n');

    // إحصائيات الغرف والتغليف والشحن
    const byRoom = {};
    const byShipType = {};
    const byPack = {};
    safeShip.forEach(s => {
        const r = (typeof shelfRegistry !== 'undefined' && shelfRegistry.get(s.shelf_id)?.room) || 'غير محدد';
        byRoom[r] = (byRoom[r] || 0) + 1;
        const st = s.shipping_type || 'غير محدد';
        byShipType[st] = (byShipType[st] || 0) + 1;
        const pk = s.packaging_type || 'كيس';
        byPack[pk] = (byPack[pk] || 0) + 1;
    });

    // بحث ذكي في الأرشيف وسجل الحركات بالكلمات المفتاحية من سؤال الموظف
    const keywords = cp22b_extractKeywords(questionText);
    const matchedArch = keywords.length
        ? safeArch.filter(a => {
            const hay = `${a.tracking_number} ${a.pkg_code} ${a.client_name} ${a.client_code} ${a.shelf_id} ${a.goods_type} ${a.notes}`.toLowerCase();
            return keywords.some(kw => hay.includes(kw));
        }).slice(0, 20)
        : [];
    const recentArch = safeArch.slice(0, 15);
    const archContextRows = [...new Map([...matchedArch, ...recentArch].map(x => [x.id, x])).values()].slice(0, 25);

    const matchedAudit = keywords.length
        ? safeAudit.filter(l => {
            const hay = `${l.action_type} ${l.tracking_number} ${l.pkg_code} ${l.client_name} ${l.client_code} ${l.from_shelf} ${l.to_shelf} ${l.details}`.toLowerCase();
            return keywords.some(kw => hay.includes(kw));
        }).slice(0, 20)
        : [];
    const recentAudit = safeAudit.slice(0, 18);
    const auditContextRows = [...new Map([...matchedAudit, ...recentAudit].map((x, idx) => [x.id || idx, x])).values()].slice(0, 25);

    const todayStr = new Date().toISOString().slice(0, 10);
    const enteredToday = safeShip.filter(s => String(s.created_at || '').slice(0, 10) === todayStr).length;
    const deliveredToday = safeArch.filter(a => String(a.delivered_at || '').slice(0, 10) === todayStr).length;

    const nowFormatted = typeof formatDateExact === 'function' ? formatDateExact(new Date().toISOString()) : todayStr;
    const agingLimit = typeof agingDays !== 'undefined' ? agingDays : 15;

    return `
=== ملخص المخزن الحي (${nowFormatted}) ===
• إجمالي الطرود الحالية: ${safeShip.length} طرد (${totals.uniqueCount} شحنة فريدة)
• الوزن الكلي الحالي: ${totals.totalWeight.toFixed(2)} kg | الحجم الكلي الحالي: ${totals.totalCbm.toFixed(4)} CBM
• الرفوف: ${occupiedShelves.length} مشغول من أصل ${allShelves.length || 49} | الفارغة (${emptyShelves.length}): ${emptyShelves.join(', ') || 'لا يوجد'}
• توزيع الغرف: ${Object.entries(byRoom).map(([k, v]) => `${k}=${v}`).join(' | ')}
• توزيع أنواع الشحن: ${Object.entries(byShipType).map(([k, v]) => `${k}=${v}`).join(' | ')}
• توزيع التغليف: ${Object.entries(byPack).map(([k, v]) => `${k}=${v}`).join(' | ')}
• حركة اليوم: أُدخل ${enteredToday} طرد | سُلّم ${deliveredToday} طرد
• الأرشيف الكلي (المُسلّمة): ${safeArch.length} طرد (${archTotals.totalWeight.toFixed(2)} kg | ${archTotals.totalCbm.toFixed(4)} CBM)
• الطرود المتأخرة (أكثر من ${agingLimit} يوم): ${agingItems.length}
• الطرود بها تناقضات بيانات: ${anomalyItems.length}
• الطرود الراجعة: ${returnedItems.length} | غير المعلومة: ${unknownItems.length}
• الطرود على الطوابق المرتفعة/العلوية (مستوى 3 أو 4): ${highLevelItems.length} طرد
• الشحنات الفاشلة المحلية (IndexedDB): ${safeFailed.length} صورة

=== أعلى 10 طرود وزناً (kg) ===
${topHeavy.map(s => fmtRow(s)).join('\n') || 'لا يوجد'}

=== أكبر 10 طرود حجماً (CBM) ===
${topCbm.map(s => fmtRow(s)).join('\n') || 'لا يوجد'}

=== أقدم 10 طرود في المخزن ===
${topOldest.map(s => fmtRow(s)).join('\n') || 'لا يوجد'}

=== الشحنات المجزّأة الناقصة حالياً (${partialLines.length}) ===
${partialLines.slice(0, 20).join('\n') || 'لا يوجد'}

=== ملخص العملاء النشطين (أعلى 25) ===
${topClientsStr || 'لا يوجد'}

=== جميع الطرود الحالية بالمخزن (${Math.min(450, safeShip.length)} من ${safeShip.length}) ===
الصيغة: الرمز | التتبع | العميل | الكود | الطابق(الغرفة) | الوزن | الحجم | التسلسل | الشحن | التغليف | البضاعة | المدة | الحالة | ملاحظات
${safeShip.slice(0, 450).map(s => fmtRow(s)).join('\n') || 'المخزن فارغ'}

=== أحدث/مطابق من أرشيف المُسلّمة (${archContextRows.length} من ${safeArch.length}) ===
${archContextRows.map(s => fmtRow(s, true)).join('\n') || 'لا يوجد'}

=== أحدث/مطابق من سجل الحركات (${auditContextRows.length} من ${safeAudit.length}) ===
${auditContextRows.map(l => {
    const m = typeof extractAuditMeta === 'function' ? extractAuditMeta(l) : { actor: 'النظام', cleanDetails: l.details || '' };
    return `[${String(l.created_at || '').slice(0, 16).replace('T', ' ')}] ${l.action_type} | ${m.actor} | ${l.pkg_code || l.tracking_number || '-'} | ${l.client_name || '-'} | ${l.from_shelf || '-'}->${l.to_shelf || '-'} | ${String(m.cleanDetails || '').slice(0, 90)}`;
}).join('\n') || 'لا يوجد'}

=== قائمة الشحنات الفاشلة المحلية (${safeFailed.length}) ===
${safeFailed.slice(0, 15).map(f => `${f.fileName || '-'} | طابق مقترح:${f.shelfId || '-'} | سبب:${f.reason || '-'} | تتبع:${f.partial?.tracking_number || '-'}`).join('\n') || 'لا يوجد'}
`.trim();
};

// عرض تنبيه محلي واضح داخل نافذة المساعد (بدون تلويث محادثة الفريق برسائل خطأ مكررة)
function cp22b_showNoticeInChat(title, desc, showSettingsBtn = false, retryQuestion = '') {
    if (!copilotMessagesEl) return;
    copilotMessagesEl.querySelectorAll('.cp-local-notice').forEach(el => el.remove());

    const el = document.createElement('div');
    el.className = 'cp-msg ai cp-local-notice';
    el.style.borderRightColor = '#dc2626';
    el.innerHTML = `
        <div class="cp-msg-head"><span>⚙️ تنبيه مساعد المخزن</span></div>
        <div class="cp-msg-body"><strong>${escHtml(title)}</strong>\n${escHtml(desc)}</div>
        <div class="cp-msg-foot" style="gap:6px;flex-wrap:wrap;">
            ${showSettingsBtn ? '<button type="button" class="cp-copy-btn" data-cp-open-settings="1" style="background:#2563eb;color:#fff;border-color:#2563eb;">⚙️ فتح إعدادات النظام و AI</button>' : ''}
            ${retryQuestion ? '<button type="button" class="cp-copy-btn" data-cp-retry="1">↻ إعادة المحاولة</button>' : ''}
        </div>
    `;
    cp22b_lastFailedQuestion = retryQuestion || '';
    copilotMessagesEl.appendChild(el);
    copilotMessagesEl.scrollTop = copilotMessagesEl.scrollHeight;
}

copilotMessagesEl?.addEventListener('click', (e) => {
    if (e.target.closest('button[data-cp-open-settings]')) {
        document.getElementById('open-settings-btn')?.click();
        return;
    }
    if (e.target.closest('button[data-cp-retry]') && cp22b_lastFailedQuestion) {
        const q = cp22b_lastFailedQuestion;
        copilotMessagesEl.querySelectorAll('.cp-local-notice').forEach(el => el.remove());
        askCopilotAI(q, null);
    }
});

// ترقية دالة الإجابة لتستخدم AI حقيقي مخصص حصراً للمخزن وبكل اللغات + ذاكرة محادثة
askCopilotAI = async function(questionText, userMsgId) {
    cp22b_updateStatusUI();
    const key = getGeminiApiKeySafe();

    if (!key) {
        cp22b_showNoticeInChat(
            'مفتاح Gemini API غير محفوظ على هذا الرابط',
            `افتح «إعدادات النظام و AI» وأدخل مفتاح Gemini API (الذي يبدأ بـ AIzaSy...) ثم اضغط حفظ.\n(ملاحظة: التخزين المحلي يختلف إذا تغيّر رابط أو رقم البورت مثل 5500 عن 5501 — الرابط الحالي: ${location.host})`,
            true,
            questionText
        );
        return;
    }

    copilotBusy = true;
    if (copilotSendBtn) copilotSendBtn.disabled = true;
    copilotTypingEl?.classList.remove('hidden');

    try {
        const warehouseCtx = buildWarehouseContextForCopilot(questionText);

        // بناء ذاكرة المحادثة (آخر 10 رسائل حقيقية بدون ردود fallback المحلية القديمة)
        const cleanHistory = copilotMessages
            .filter(m =>
                m.id !== userMsgId &&
                !m.metadata?.fallback &&
                !String(m.content || '').includes('رد محلي سريع')
            )
            .slice(-10)
            .map(m => ({
                role: m.role === 'ai' ? 'model' : 'user',
                text: m.role === 'ai'
                    ? String(m.content || '').slice(0, 1200)
                    : `${m.sender_name || 'موظف'}: ${String(m.content || '').slice(0, 600)}`
            }));

        const contentsHistory = [];
        for (const item of cleanHistory) {
            if (!contentsHistory.length && item.role === 'model') continue;
            if (contentsHistory.length && contentsHistory[contentsHistory.length - 1].role === item.role) {
                contentsHistory[contentsHistory.length - 1].parts[0].text += `\n\n${item.text}`;
            } else {
                contentsHistory.push({ role: item.role, parts: [{ text: item.text }] });
            }
        }
        // ضمان أن تسبق آخر رسالة user أي رسالة أخرى بشكل صحيح
        if (contentsHistory.length && contentsHistory[contentsHistory.length - 1].role === 'user') {
            contentsHistory.pop();
        }

        const latestTurnText = `${warehouseCtx}\n\n========================\nرسالة/سؤال الموظف الحالي (${currentUser?.display_name || 'موظف'}):\n${questionText}`;
        contentsHistory.push({ role: 'user', parts: [{ text: latestTurnText }] });

        const sysPrompt = `أنت "مساعد المخزن الذكي" المبرمج حصراً لنظام مخزن شركة الوسام إكسبريس (المخزن الذكي 3D) في بغداد.

قواعدك الأساسية الثابتة:
1. التخصص الحصري بالمخزن: تجيب فقط على الأسئلة والمهام المتعلقة بالمخزن، الشحنات، الطرود، أرقام التتبع، رموز PKG، العملاء، الرفوف والطوابق والغرف، الأوزان (kg)، الأحجام (CBM)، الشحن الجوي والبحري، التغليف، المتأخرة، الراجعة، غير المعلومة، التناقضات، الشحنات الناقصة/المجزّأة، أرشيف المُسلّمة، الشحنات الفاشلة، سجل الحركات، أداء الموظفين (حسب البيانات المرفقة فقط)، أو صياغة رسائل وتقارير وتنبيهات للعملاء والموظفين تخص الشحنات.
2. رفض الأسئلة الخارجة عن المخزن: إذا سأل المستخدم عن أي شيء لا علاقة له بالمخزن (طبخ، رياضة، نكت، سياسة، برمجة عامة، أخبار، معلومات عامة...)، اعتذر بلطف واختصار بنفس لغة/لهجة المستخدم وذكّره أنك مساعد مخصص حصراً لنظام المخزن.
3. مطابقة اللغة واللهجة تلقائياً:
   - إذا سألك باللهجة العراقية (مثل: شنو، وين، شكد، منو، شعندي، صغلي...) جاوب بعراقي مهذّب وطبيعي وواضح.
   - إذا سألك بالعربية الفصحى جاوب بفصحى سلسة واحترافية.
   - إذا سألك بالإنكليزية (English) جاوب بإنكليزية واضحة ومهنية.
   - إذا سألك بأي لغة أخرى جاوب بنفس لغته.
4. الدقة التامة وعدم الاختلاق: اعتمد حصراً على البيانات الحية المرفقة. لا تخترع أي رقم تتبع أو اسم عميل أو وزن أو طابق غير موجود في البيانات. اذكر دائماً رمز الطرد داخل \`...\` والطابق واسم العميل والوزن/الحجم عند عرض شحنات.
5. فهم الأسئلة العامة بذكاء: إذا سأل مثلاً عن "شحنات مرتفعة" أو "high shipments"، اعرض بإيجاز أوضح 3 زوايا من البيانات الحقيقية: (أ) أعلى الطرود وزناً، (ب) أكبر الطرود حجماً CBM، و(ج) الطرود الموجودة على الطوابق المرتفعة/العلوية (مستوى 3 و4)، ثم اسأله إذا كان يقصد زاوية محددة.
6. الترتيب والاختصار: استخدم نقاطاً مرتبة وواضحة ومناسبة للعرض داخل نافذة محادثة. لا تطبع بيانات خام ضخمة بلا داعٍ.`;

        const replyContent = await callGeminiGeneralSafe({
            systemInstruction: sysPrompt,
            contentsHistory,
            jsonMode: false
        });

        const aiMsg = {
            id: genCopilotMsgId('AI'),
            role: 'ai',
            sender_name: 'مساعد المخزن الذكي',
            sender_username: 'ai-copilot',
            sender_role: 'نظام',
            content: replyContent,
            reply_to_id: userMsgId,
            metadata: { real_ai: true, model: cp22b_cachedModel },
            created_at: new Date().toISOString()
        };

        copilotTypingEl?.classList.add('hidden');
        copilotBusy = false;
        if (copilotSendBtn) copilotSendBtn.disabled = false;

        await persistCopilotMessage(aiMsg);
        logAudit('مساعد AI', {
            source: 'مساعد المخزن الذكي',
            details: `رد AI حقيقي (${cp22b_cachedModel || 'gemini'}) على سؤال: "${String(questionText).slice(0, 120)}"`
        });
    } catch (err) {
        copilotTypingEl?.classList.add('hidden');
        copilotBusy = false;
        if (copilotSendBtn) copilotSendBtn.disabled = false;

        const msg = String(err?.message || err || 'خطأ غير معروف');
        cp22b_showNoticeInChat(
            'تعذّر الحصول على رد من الذكاء الاصطناعي',
            msg,
            /INVALID_KEY|NO_API_KEY/i.test(msg),
            questionText
        );
    }
};

// تحديث مؤشر حالة الاتصال عند فتح نافذة المساعد أو تشغيل النظام
document.getElementById('open-copilot-btn')?.addEventListener('click', cp22b_updateStatusUI);
document.getElementById('copilot-fab')?.addEventListener('click', cp22b_updateStatusUI);
cp22b_updateStatusUI();

// ==========================================
// 22-C. إصلاح قراءة وحفظ مفتاح Gemini API بدون قيود صيغة صارمة
//       + إدخال وتجربة المفتاح مباشرة من داخل نافذة المساعد + تشخيص آمن
// ==========================================
let cp22c_memoryKey = '';

function cp22c_cleanKey(raw) {
    return String(raw || '').replace(/[\s\u200B-\u200D\uFEFF]+/g, '');
}

function cp22c_isProbableKey(val) {
    const s = cp22c_cleanKey(val);
    if (s.length < 20 || s.length > 220) return false;
    if (/^eyJ/i.test(s)) return false; // تجاهل رموز JWT الخاصة بقاعدة البيانات
    if (/^https?:\/\//i.test(s)) return false;
    if (/^[•*]+$/.test(s)) return false;
    if (/^(true|false|null|undefined)$/i.test(s)) return false;
    if (/^(SES|PKG|CP|AI|USR|N)-/i.test(s)) return false;
    return /^[A-Za-z0-9\-_\.]+$/.test(s);
}

function cp22c_maskKey(val) {
    const s = cp22c_cleanKey(val);
    if (!s) return 'فارغ';
    if (s.length <= 8) return `(${s.length} حرف — قصير جداً)`;
    return `${s.slice(0, 4)}...${s.slice(-4)} (${s.length} حرف)`;
}

function cp22c_saveKeyEverywhere(rawKey) {
    const cleaned = cp22c_cleanKey(rawKey);
    if (!cleaned) return '';
    cp22c_memoryKey = cleaned;
    cp22b_cachedModel = '';
    try { localStorage.setItem('wh_gemini_api_key', cleaned); } catch (_) {}
    const settingsInput = document.getElementById('api-key-input');
    if (settingsInput) settingsInput.value = cleaned;
    return cleaned;
}

// قراءة مرنة تشمل الذاكرة، التخزين المحلي، حقل الإعدادات، والمتغيرات العامة
getGeminiApiKeySafe = function() {
    if (cp22c_isProbableKey(cp22c_memoryKey)) return cp22c_cleanKey(cp22c_memoryKey);

    // 1. المفتاح المحفوظ مباشرةً من المساعد أو من الإعدادات
    for (const store of [localStorage, sessionStorage]) {
        try {
            const direct = store.getItem('wh_gemini_api_key');
            if (cp22c_isProbableKey(direct)) return cp22c_cleanKey(direct);
        } catch (_) {}
    }

    // 2. حقل نافذة الإعدادات (#api-key-input)
    const inputVal = cp22c_cleanKey(document.getElementById('api-key-input')?.value || '');
    if (cp22c_isProbableKey(inputVal)) return inputVal;

    // 3. مفاتيح التخزين الشائعة (نص مباشر أو داخل JSON)
    const knownNames = [
        'gemini_api_key', 'geminiApiKey', 'GEMINI_API_KEY',
        'apiKey', 'api_key', 'wh_api_key', 'geminiKey',
        'warehouse_api_key', 'warehouse_gemini_key', 'settings', 'appSettings', 'wh_settings'
    ];
    for (const store of [localStorage, sessionStorage]) {
        for (const name of knownNames) {
            try {
                const raw = store.getItem(name);
                if (!raw) continue;
                const trimmed = raw.trim();
                if (trimmed.startsWith('{')) {
                    const obj = JSON.parse(trimmed);
                    for (const [ok, ov] of Object.entries(obj || {})) {
                        if (/gemini|api.?key/i.test(ok) && typeof ov === 'string' && cp22c_isProbableKey(ov)) {
                            return cp22c_cleanKey(ov);
                        }
                    }
                } else if (cp22c_isProbableKey(trimmed)) {
                    return cp22c_cleanKey(trimmed);
                }
            } catch (_) {}
        }
    }

    // 4. مسح شامل لأي قيمة تبدأ بصيغ مفاتيح Google (AIza أو AQ.)
    const googlePatterns = [/AIza[0-9A-Za-z\-_]{20,}/, /AQ\.[0-9A-Za-z\-_\.]{20,}/];
    for (const store of [localStorage, sessionStorage]) {
        try {
            for (let i = 0; i < store.length; i++) {
                const val = String(store.getItem(store.key(i)) || '');
                for (const pat of googlePatterns) {
                    const m = val.match(pat);
                    if (m) return m[0];
                }
            }
        } catch (_) {}
    }

    // 5. المتغيرات البرمجية داخل app.js (إن كان المفتاح مكتوباً في الكود)
    const probeGetters = [
        () => (typeof geminiApiKey !== 'undefined' ? geminiApiKey : ''),
        () => (typeof GEMINI_API_KEY !== 'undefined' ? GEMINI_API_KEY : ''),
        () => (typeof geminiKey !== 'undefined' ? geminiKey : ''),
        () => (typeof apiKey !== 'undefined' ? apiKey : ''),
        () => (typeof API_KEY !== 'undefined' ? API_KEY : ''),
        () => (typeof settings !== 'undefined' ? (settings?.gemini_api_key || settings?.apiKey || '') : ''),
        () => (typeof appSettings !== 'undefined' ? (appSettings?.gemini_api_key || appSettings?.apiKey || '') : '')
    ];
    for (const fn of probeGetters) {
        try {
            const candidate = cp22c_cleanKey(fn());
            if (cp22c_isProbableKey(candidate)) return candidate;
        } catch (_) {}
    }

    return '';
};

// التقاط زر «حفظ الإعدادات» عبر document حتى لو استُبدل الزر برمجياً في مكان آخر
document.addEventListener('click', (e) => {
    if (!e.target.closest('#save-settings-btn')) return;
    const raw = document.getElementById('api-key-input')?.value || '';
    const cleaned = cp22c_cleanKey(raw);
    if (cleaned.length >= 10) {
        cp22c_saveKeyEverywhere(cleaned);
    }
    setTimeout(() => cp22b_updateStatusUI(), 150);
}, true);

// عرض مؤشر الاتصال مع أول وآخر 4 أحرف فقط من المفتاح المكتشف
cp22b_updateStatusUI = function() {
    const sub = document.getElementById('copilot-subtitle');
    if (!sub) return;
    const key = getGeminiApiKeySafe();
    if (key) {
        sub.textContent = `🟢 AI حقيقي متصل (${key.slice(0, 4)}...${key.slice(-4)}) — عربي / عراقي / إنكليزي`;
        sub.style.color = '#bbf7d0';
    } else {
        sub.textContent = '🔴 لم يُكتشف مفتاح Gemini API — ألصقه بالأسفل مباشرةً أو في الإعدادات';
        sub.style.color = '#fecaca';
    }
};

// سطر تشخيصي آمن يوضح حالة الحقل والمفاتيح المحفوظة دون كشف المفتاح كاملاً
function cp22c_buildDiagnosticLine() {
    const inputVal = cp22c_cleanKey(document.getElementById('api-key-input')?.value || '');
    const lsKeys = [];
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (/key|api|gemini|setting/i.test(k || '')) {
                lsKeys.push(`${k}: ${cp22c_maskKey(localStorage.getItem(k))}`);
            }
        }
    } catch (_) {}
    return `تشخيص: حقل الإعدادات = ${cp22c_maskKey(inputVal)}${lsKeys.length ? ` | مفاتيح محفوظة = [${lsKeys.join(' ، ')}]` : ' | لا توجد مفاتيح API في localStorage'}`;
}

// إضافة حقل لصق وتجربة المفتاح مباشرةً داخل رسالة التنبيه في المحادثة
cp22b_showNoticeInChat = function(title, desc, showSettingsBtn = false, retryQuestion = '') {
    if (!copilotMessagesEl) return;
    copilotMessagesEl.querySelectorAll('.cp-local-notice').forEach(el => el.remove());

    const needsKey = /غير محفوظ|NO_API_KEY|INVALID_KEY/i.test(title + ' ' + desc);
    const el = document.createElement('div');
    el.className = 'cp-msg ai cp-local-notice';
    el.style.borderRightColor = '#dc2626';

    const keyBoxHtml = needsKey ? `
        <div style="margin-top:8px;padding:8px;border-radius:10px;background:rgba(15,23,42,0.05);border:1px dashed #94a3b8;display:flex;flex-direction:column;gap:6px;">
            <div style="font-size:0.75rem;font-weight:700;">ألصق مفتاح Gemini API هنا مباشرةً ليُحفظ ويُختبر فوراً:</div>
            <div style="display:flex;gap:5px;align-items:center;">
                <input type="password" id="cp22c-inline-key-input" placeholder="AIzaSy..." autocomplete="off" dir="ltr" style="flex:1;padding:6px 8px;border-radius:8px;border:1px solid #cbd5e1;font-size:0.78rem;min-width:0;">
                <button type="button" class="cp-copy-btn" data-cp22c-toggle-eye="1" title="إظهار / إخفاء">👁</button>
            </div>
            <button type="button" class="cp-copy-btn" data-cp22c-save-test="1" style="background:#16a34a;color:#fff;border-color:#16a34a;padding:6px 10px;">💾 حفظ المفتاح وتشغيل المساعد الآن</button>
            <small id="cp22c-diag-line" style="font-size:0.68rem;opacity:0.85;word-break:break-word;direction:rtl;">${escHtml(cp22c_buildDiagnosticLine())}</small>
        </div>
    ` : '';

    el.innerHTML = `
        <div class="cp-msg-head"><span>⚙️ تنبيه مساعد المخزن</span></div>
        <div class="cp-msg-body"><strong>${escHtml(title)}</strong>\n${escHtml(desc)}</div>
        ${keyBoxHtml}
        <div class="cp-msg-foot" style="gap:6px;flex-wrap:wrap;">
            ${showSettingsBtn ? '<button type="button" class="cp-copy-btn" data-cp-open-settings="1" style="background:#2563eb;color:#fff;border-color:#2563eb;">⚙️ فتح الإعدادات</button>' : ''}
            ${retryQuestion ? '<button type="button" class="cp-copy-btn" data-cp-retry="1">↻ إعادة المحاولة</button>' : ''}
        </div>
    `;
    cp22b_lastFailedQuestion = retryQuestion || '';
    copilotMessagesEl.appendChild(el);
    copilotMessagesEl.scrollTop = copilotMessagesEl.scrollHeight;
};

copilotMessagesEl?.addEventListener('click', async (e) => {
    if (e.target.closest('button[data-cp22c-toggle-eye]')) {
        const inp = document.getElementById('cp22c-inline-key-input');
        if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
        return;
    }

    const saveBtn = e.target.closest('button[data-cp22c-save-test]');
    if (!saveBtn) return;

    const inp = document.getElementById('cp22c-inline-key-input');
    const cleaned = cp22c_cleanKey(inp?.value || '');
    if (!cp22c_isProbableKey(cleaned)) {
        showToast(`القيمة المُدخلة لا تبدو كمفتاح صالح (${cp22c_maskKey(cleaned)}) — تأكد من نسخ المفتاح كاملاً`, 'error');
        return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = '⏳ جاري الحفظ والاختبار...';
    cp22c_saveKeyEverywhere(cleaned);
    cp22b_updateStatusUI();

    const pendingQ = cp22b_lastFailedQuestion;
    copilotMessagesEl.querySelectorAll('.cp-local-notice').forEach(el => el.remove());

    if (pendingQ) {
        showToast('تم حفظ المفتاح! جاري إعادة إرسال سؤالك للمساعد...', 'success');
        await askCopilotAI(pendingQ, null);
    } else {
        try {
            await callGeminiGeneralSafe({ promptText: 'أجب بكلمة واحدة فقط: متصل' });
            showToast('✅ تم التحقق من المفتاح بنجاح — المساعد جاهز!', 'success');
        } catch (err) {
            cp22b_showNoticeInChat('تعذّر التحقق من المفتاح', String(err?.message || err), true, '');
        }
    }
});

cp22b_updateStatusUI();

// ==========================================
// 22-D. معالجة خطأ QUOTA_EXCEEDED (429) الحقيقي
//       + تجربة جميع الموديلات المتاحة تلقائياً + تقليص حجم الطلب
//       + إظهار نص الخطأ الفعلي من Google + زر تغيير المفتاح
// ==========================================
const cp22d_cooldownMap = new Map(); // model -> timestamp (ms)
let cp22d_lastKeyHash = '';
let cp22d_lastAttemptReport = [];

function cp22d_parseApiError(status, data) {
    const rawMsg = String(data?.error?.message || `HTTP ${status}`).replace(/\s+/g, ' ').trim();
    const statusStr = String(data?.error?.status || '');
    const combined = `${rawMsg} ${statusStr}`;

    const isAuth =
        status === 401 ||
        status === 403 ||
        (status === 400 && /API_KEY_INVALID|API key not valid|invalid api key/i.test(combined)) ||
        /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(combined);

    const isLimitZero = /limit\s*[:=]\s*0\b/i.test(rawMsg);
    const isDaily = /PerDay|per day|daily/i.test(rawMsg);
    const isRate = status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(combined);
    const isNotFound = status === 404 || /not found|not supported for generateContent/i.test(rawMsg);

    return { status, rawMsg, statusStr, isAuth, isLimitZero, isDaily, isRate, isNotFound };
}

function cp22d_orderModels(modelsList) {
    const now = Date.now();
    const unique = [...new Set(modelsList.filter(Boolean))];
    const ready = unique.filter(m => (cp22d_cooldownMap.get(m) || 0) <= now);
    const cooling = unique.filter(m => (cp22d_cooldownMap.get(m) || 0) > now);
    return [...ready, ...cooling];
}

// جلب قائمة الموديلات المتاحة مع ترتيب الموديلات الخفيفة والأسرع للحصص المجانية
async function cp22d_discoverModelsSmart(key) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
        const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
            { signal: ctrl.signal }
        );
        clearTimeout(timer);
        if (!res.ok) return [];
        const data = await res.json().catch(() => ({}));
        const models = (data?.models || [])
            .filter(m =>
                Array.isArray(m.supportedGenerationMethods) &&
                m.supportedGenerationMethods.includes('generateContent') &&
                /gemini/i.test(m.name || '') &&
                !/(embedding|imagen|tts|audio|aqa|veo|learnlm|robotics|computer-use|image)/i.test(m.name || '')
            )
            .map(m => String(m.name).replace(/^models\//, ''));

        const score = (n) => {
            let s = 0;
            if (/flash-lite/i.test(n)) s += 55;
            else if (/flash/i.test(n)) s += 50;
            if (/2\.5/.test(n)) s += 28;
            else if (/2\.0/.test(n)) s += 22;
            else if (/3\.|3-/.test(n)) s += 18;
            else if (/1\.5/.test(n)) s += 10;
            if (/preview|exp/i.test(n)) s -= 12;
            if (/pro/i.test(n)) s -= 20;
            return s;
        };
        return [...new Set(models)].sort((a, b) => score(b) - score(a)).slice(0, 8);
    } catch (_) {
        clearTimeout(timer);
        return [];
    }
}

cp22b_updateStatusUI = function() {
    const sub = document.getElementById('copilot-subtitle');
    if (!sub) return;
    const key = getGeminiApiKeySafe();
    if (key) {
        const modelPart = cp22b_cachedModel ? ` • ${cp22b_cachedModel}` : '';
        const isAQ = key.startsWith('AQ.');
        sub.textContent = `🟢 AI متصل (${key.slice(0, 4)}...${key.slice(-4)}${modelPart})${isAQ ? ' ⚠️ صيغة AQ' : ''}`;
        sub.style.color = isAQ ? '#fde68a' : '#bbf7d0';
    } else {
        sub.textContent = '🔴 لم يُكتشف مفتاح Gemini API — ألصقه من الإعدادات أو من رسالة التنبيه';
        sub.style.color = '#fecaca';
    }
};

// محرك الاتصال المعدّل: لا يتوقف عند 429 بل يجرّب كل الموديلات ويسجل سبب فشل كل واحد
callGeminiGeneralSafe = async function({
    promptText = '',
    imageDataUrl = null,
    systemInstruction = '',
    jsonMode = false,
    contentsHistory = null
}) {
    const key = getGeminiApiKeySafe();
    if (!key) throw new Error('NO_API_KEY');

    const keyHash = cp22b_simpleHash(key);
    if (keyHash !== cp22d_lastKeyHash) {
        cp22b_cachedModel = '';
        cp22d_cooldownMap.clear();
        cp22d_lastKeyHash = keyHash;
    }

    let contents = [];
    if (Array.isArray(contentsHistory) && contentsHistory.length) {
        contents = contentsHistory;
    } else {
        const parts = [];
        if (promptText) parts.push({ text: promptText });
        if (imageDataUrl && String(imageDataUrl).startsWith('data:')) {
            const commaIdx = imageDataUrl.indexOf(',');
            if (commaIdx !== -1) {
                const header = imageDataUrl.slice(0, commaIdx);
                const base64 = imageDataUrl.slice(commaIdx + 1);
                const mimeMatch = header.match(/data:([^;]+);/);
                parts.push({
                    inlineData: { mimeType: mimeMatch ? mimeMatch[1] : 'image/jpeg', data: base64 }
                });
            }
        }
        contents = [{ role: 'user', parts }];
    }

    const body = {
        contents,
        generationConfig: {
            temperature: jsonMode ? 0.15 : 0.35,
            maxOutputTokens: jsonMode ? 1200 : 1500
        }
    };
    if (systemInstruction) {
        body.systemInstruction = { parts: [{ text: systemInstruction }] };
    }
    if (jsonMode) {
        body.generationConfig.responseMimeType = 'application/json';
    }

    const attemptReport = [];
    let anyLimitZero = false;
    let anyDaily = false;
    let anyRate = false;
    let lastRawMsg = '';

    const runBatch = async (models) => {
        for (const model of models) {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 22000);
            try {
                const res = await fetch(
                    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(body),
                        signal: ctrl.signal
                    }
                );
                clearTimeout(timer);
                const data = await res.json().catch(() => ({}));

                if (!res.ok) {
                    const info = cp22d_parseApiError(res.status, data);
                    lastRawMsg = info.rawMsg;
                    attemptReport.push(`${model} [${res.status}]: ${info.rawMsg.slice(0, 140)}`);

                    if (info.isAuth) {
                        const err = new Error(`INVALID_KEY: ${info.rawMsg}`);
                        err.fatal = true;
                        err.details = attemptReport;
                        throw err;
                    }
                    if (info.isLimitZero) anyLimitZero = true;
                    if (info.isDaily) anyDaily = true;
                    if (info.isRate) {
                        anyRate = true;
                        // وضع الموديل باستراحة مؤقتة ثم تجربة الموديل التالي مباشرةً
                        cp22d_cooldownMap.set(model, Date.now() + (info.isDaily || info.isLimitZero ? 600000 : 90000));
                    }
                    continue;
                }

                const cand = data?.candidates?.[0];
                const outText = cand?.content?.parts?.map(p => p.text || '').join('').trim();
                if (outText) {
                    cp22b_cachedModel = model;
                    cp22d_lastAttemptReport = [];
                    cp22b_updateStatusUI();
                    return outText;
                }
                attemptReport.push(`${model}: رد فارغ (${cand?.finishReason || 'unknown'})`);
            } catch (err) {
                clearTimeout(timer);
                if (err?.fatal) throw err;
                const m = err?.name === 'AbortError' ? 'انتهت المهلة (22 ثانية)' : String(err?.message || err);
                attemptReport.push(`${model}: ${m}`);
                lastRawMsg = m;
            }
        }
        return null;
    };

    const initialList = cp22d_orderModels([
        cp22b_cachedModel,
        'gemini-2.5-flash',
        'gemini-2.5-flash-lite',
        'gemini-2.0-flash',
        'gemini-2.0-flash-lite',
        'gemini-1.5-flash'
    ]);

    let result = await runBatch(initialList);
    if (!result) {
        const discovered = await cp22d_discoverModelsSmart(key);
        const remaining = cp22d_orderModels(discovered.filter(m => !initialList.includes(m)));
        if (remaining.length) {
            result = await runBatch(remaining);
        }
    }

    if (result) return result;

    cp22d_lastAttemptReport = attemptReport;
    let tag = 'API_ERROR';
    if (anyLimitZero) tag = 'QUOTA_ZERO';
    else if (anyDaily) tag = 'QUOTA_DAILY';
    else if (anyRate) tag = 'QUOTA_EXCEEDED';

    const finalErr = new Error(`${tag}: ${lastRawMsg || 'فشلت جميع الموديلات المتاحة.'}`);
    finalErr.details = attemptReport;
    finalErr.tag = tag;
    throw finalErr;
};

// بناء سياق مخزن مضغوط وأخف بكثير على حد التوكنز (مع وضع slim احتياطي)
buildWarehouseContextForCopilot = function(questionText = '', mode = 'normal') {
    const safeShip = Array.isArray(shipments) ? shipments : [];
    const safeArch = Array.isArray(archive) ? archive : [];
    const safeAudit = Array.isArray(auditLogs) ? auditLogs : [];
    const safeFailed = Array.isArray(failedQueue) ? failedQueue : [];
    const isSlim = mode === 'slim';

    const totals = typeof calculateUniqueTotals === 'function'
        ? calculateUniqueTotals(safeShip)
        : { uniqueCount: safeShip.length, totalWeight: 0, totalCbm: 0 };
    const allShelves = Array.isArray(ALL_SHELVES) ? ALL_SHELVES : [];
    const occupiedShelves = [...new Set(safeShip.map(s => s.shelf_id).filter(Boolean))];
    const emptyShelves = allShelves.filter(sh => !occupiedShelves.includes(sh));

    const daysInWh = (iso) => {
        if (!iso) return 0;
        const ts = new Date(iso).getTime();
        return Number.isFinite(ts) ? Math.max(0, Math.floor((Date.now() - ts) / 86400000)) : 0;
    };
    const isOld = (s) => typeof isAging === 'function' && isAging(s.created_at);
    const agingItems = safeShip.filter(isOld);
    const anomalyItems = typeof detectShipmentAnomalies === 'function'
        ? safeShip.filter(s => detectShipmentAnomalies(s).length > 0)
        : [];
    const returnedItems = safeShip.filter(s => s.packaging_type === 'راجع' || String(s.notes || '').includes('راجع'));
    const unknownItems = safeShip.filter(s => String(s.tracking_number || '').startsWith('UNKNOWN-') || String(s.notes || '').includes('غير معلوم'));

    const keywords = cp22b_extractKeywords(questionText);
    const fmtCompact = (s, isArch = false) => {
        const flags = [
            !isArch && isOld(s) ? 'متأخر' : '',
            s.packaging_type === 'راجع' || String(s.notes || '').includes('راجع') ? 'راجع' : '',
            String(s.tracking_number || '').startsWith('UNKNOWN-') ? 'غيرمعلوم' : ''
        ].filter(Boolean).join(',');
        return `${s.pkg_code || s.tracking_number || '-'}|${s.tracking_number || '-'}|${s.client_name || '-'}(${s.client_code || '-'})|${s.shelf_id || '-'}|${Number(s.weight_kg || 0).toFixed(1)}kg|${Number(s.cbm || 0).toFixed(3)}CBM|${s.shipping_type || '-'}|${s.packaging_type || '-'}|${isArch ? 'مُسلّم' : `${daysInWh(s.created_at)}ي`}${flags ? `|${flags}` : ''}`;
    };

    // إعطاء الأولوية للشحنات المطابقة لكلمات السؤال لتوفير التوكنز والحفاظ على الدقة
    const maxShipRows = isSlim ? 25 : 140;
    let prioritized = safeShip;
    if (keywords.length && safeShip.length > maxShipRows) {
        const matched = safeShip.filter(s => {
            const hay = `${s.tracking_number} ${s.pkg_code} ${s.client_name} ${s.client_code} ${s.shelf_id} ${s.shipping_type} ${s.packaging_type} ${s.goods_type} ${s.notes}`.toLowerCase();
            return keywords.some(kw => hay.includes(kw));
        });
        const rest = safeShip.filter(s => !matched.includes(s));
        prioritized = [...matched, ...rest];
    }

    const clientMap = new Map();
    safeShip.forEach(s => {
        const k = `${s.client_name || 'بدون اسم'}(${s.client_code || '-'})`;
        if (!clientMap.has(k)) clientMap.set(k, { c: 0, w: 0, v: 0, ag: 0 });
        const o = clientMap.get(k);
        o.c++; o.w += Number(s.weight_kg || 0); o.v += Number(s.cbm || 0); if (isOld(s)) o.ag++;
    });
    const topClients = [...clientMap.entries()]
        .sort((a, b) => b[1].c - a[1].c || b[1].w - a[1].w)
        .slice(0, isSlim ? 6 : 15)
        .map(([k, v]) => `${k}: ${v.c}طرد/${v.w.toFixed(1)}kg/${v.v.toFixed(3)}CBM/متأخر:${v.ag}`)
        .join(' ; ');

    const matchedArch = (!isSlim && keywords.length)
        ? safeArch.filter(a => {
            const h = `${a.tracking_number} ${a.pkg_code} ${a.client_name} ${a.client_code} ${a.shelf_id}`.toLowerCase();
            return keywords.some(kw => h.includes(kw));
        }).slice(0, 10)
        : [];
    const archRows = [...matchedArch, ...safeArch.slice(0, isSlim ? 0 : 5)].slice(0, 12);

    const matchedAudit = (!isSlim && keywords.length)
        ? safeAudit.filter(l => {
            const h = `${l.action_type} ${l.tracking_number} ${l.pkg_code} ${l.client_name} ${l.details}`.toLowerCase();
            return keywords.some(kw => h.includes(kw));
        }).slice(0, 8)
        : [];
    const audRows = [...matchedAudit, ...safeAudit.slice(0, isSlim ? 0 : 4)].slice(0, 10);

    return [
        `ملخص المخزن الحي (${new Date().toISOString().slice(0, 16).replace('T', ' ')}):`,
        `الطرود الحالية: ${safeShip.length} (${totals.uniqueCount} شحنة) | الوزن: ${totals.totalWeight.toFixed(2)}kg | الحجم: ${totals.totalCbm.toFixed(4)}CBM`,
        `الرفوف: ${occupiedShelves.length}/${allShelves.length || 49} مشغول | الفارغة(${emptyShelves.length}): ${emptyShelves.slice(0, 20).join(',')}`,
        `الأرشيف: ${safeArch.length} | المتأخرة(>${typeof agingDays !== 'undefined' ? agingDays : 15}ي): ${agingItems.length} | تناقضات: ${anomalyItems.length} | راجع: ${returnedItems.length} | غيرمعلوم: ${unknownItems.length} | فاشلة: ${safeFailed.length}`,
        `أبرز العملاء: ${topClients || 'لا يوجد'}`,
        `الطرود الحالية (${Math.min(maxShipRows, prioritized.length)}/${safeShip.length}) [الرمز|التتبع|العميل|الطابق|الوزن|CBM|الشحن|التغليف|المدة]:`,
        prioritized.slice(0, maxShipRows).map(s => fmtCompact(s, false)).join('\n') || 'المخزن فارغ',
        ...(archRows.length ? [`الأرشيف (عينة/مطابق ${archRows.length}/${safeArch.length}):`, archRows.map(s => fmtCompact(s, true)).join('\n')] : []),
        ...(audRows.length ? [`سجل الحركات (عينة/مطابق ${audRows.length}):`, audRows.map(l => `${String(l.created_at || '').slice(0, 10)}|${l.action_type}|${l.pkg_code || l.tracking_number || '-'}|${l.from_shelf || '-'}->${l.to_shelf || '-'}`).join('\n')] : [])
    ].join('\n');
};

// رسالة خطأ واضحة تعرض سبب الرفض الفعلي + تفاصيل الموديلات + زر تغيير المفتاح
cp22b_showNoticeInChat = function(title, desc, showSettingsBtn = false, retryQuestion = '', technicalLines = []) {
    if (!copilotMessagesEl) return;
    copilotMessagesEl.querySelectorAll('.cp-local-notice').forEach(el => el.remove());

    const key = getGeminiApiKeySafe();
    const isAQ = key.startsWith('AQ.');
    const autoOpenKeyBox = /غير محفوظ|NO_API_KEY|INVALID_KEY|QUOTA_ZERO/i.test(title + ' ' + desc);
    const techHtml = Array.isArray(technicalLines) && technicalLines.length
        ? `<details style="margin-top:6px;font-size:0.71rem;opacity:0.9;"><summary style="cursor:pointer;font-weight:700;">عرض تفاصيل رد السيرفر (${technicalLines.length} موديل)</summary><div dir="ltr" style="margin-top:4px;text-align:left;background:rgba(15,23,42,0.06);padding:6px;border-radius:7px;max-height:110px;overflow-y:auto;font-family:Consolas,monospace;line-height:1.45;">${technicalLines.map(l => escHtml(l)).join('<br>')}</div></details>`
        : '';

    const el = document.createElement('div');
    el.className = 'cp-msg ai cp-local-notice';
    el.style.borderRightColor = '#dc2626';
    el.innerHTML = `
        <div class="cp-msg-head"><span>⚙️ تنبيه مساعد المخزن</span></div>
        <div class="cp-msg-body"><strong>${escHtml(title)}</strong>\n${escHtml(desc)}${isAQ ? '\n\n💡 <strong>ملاحظة مهمّة:</strong> المفتاح المحفوظ حالياً يبدأ بـ <code dir="ltr">AQ.</code> — مفاتيح Gemini API القياسية من Google AI Studio تبدأ عادةً بـ <code dir="ltr">AIzaSy...</code>.' : ''}</div>
        ${techHtml}
        <div id="cp22d-keybox-wrap" class="${autoOpenKeyBox ? '' : 'hidden'}" style="margin-top:8px;padding:8px;border-radius:10px;background:rgba(15,23,42,0.05);border:1px dashed #94a3b8;display:flex;flex-direction:column;gap:6px;">
            <div style="font-size:0.75rem;font-weight:700;">ألصق مفتاح Gemini API جديد (من Google AI Studio) ليُحفظ ويُختبر فوراً:</div>
            <div style="display:flex;gap:5px;align-items:center;">
                <input type="password" id="cp22c-inline-key-input" placeholder="AIzaSy..." autocomplete="off" dir="ltr" style="flex:1;padding:6px 8px;border-radius:8px;border:1px solid #cbd5e1;font-size:0.78rem;min-width:0;">
                <button type="button" class="cp-copy-btn" data-cp22c-toggle-eye="1" title="إظهار / إخفاء">👁</button>
            </div>
            <button type="button" class="cp-copy-btn" data-cp22c-save-test="1" style="background:#16a34a;color:#fff;border-color:#16a34a;padding:6px 10px;">💾 حفظ المفتاح وتشغيل المساعد الآن</button>
        </div>
        <div class="cp-msg-foot" style="gap:6px;flex-wrap:wrap;">
            <button type="button" class="cp-copy-btn" data-cp22d-show-keybox="1" style="background:#0f766e;color:#fff;border-color:#0f766e;">🔑 تغيير المفتاح</button>
            ${showSettingsBtn ? '<button type="button" class="cp-copy-btn" data-cp-open-settings="1" style="background:#2563eb;color:#fff;border-color:#2563eb;">⚙️ الإعدادات</button>' : ''}
            ${retryQuestion ? '<button type="button" class="cp-copy-btn" data-cp-retry="1">↻ إعادة المحاولة</button>' : ''}
        </div>
    `;
    cp22b_lastFailedQuestion = retryQuestion || '';
    copilotMessagesEl.appendChild(el);
    copilotMessagesEl.scrollTop = copilotMessagesEl.scrollHeight;
};

copilotMessagesEl?.addEventListener('click', (e) => {
    if (e.target.closest('button[data-cp22d-show-keybox]')) {
        const wrap = copilotMessagesEl.querySelector('#cp22d-keybox-wrap');
        wrap?.classList.toggle('hidden');
        copilotMessagesEl.querySelector('#cp22c-inline-key-input')?.focus();
    }
});

// ترقية دالة المحادثة مع إعادة محاولة تلقائية بالوضع الخفيف عند خطأ التوكنز/المعدل
askCopilotAI = async function(questionText, userMsgId) {
    cp22b_updateStatusUI();
    const key = getGeminiApiKeySafe();
    if (!key) {
        cp22b_showNoticeInChat(
            'مفتاح Gemini API غير محفوظ على هذا الرابط',
            `ألصق مفتاحك أدناه أو افتح إعدادات النظام و AI (الرابط الحالي: ${location.host}).`,
            true,
            questionText
        );
        return;
    }

    copilotBusy = true;
    if (copilotSendBtn) copilotSendBtn.disabled = true;
    copilotTypingEl?.classList.remove('hidden');

    const sysPrompt = `أنت "مساعد المخزن الذكي" المخصص حصراً لنظام مخزن شركة الوسام إكسبريس (المخزن الذكي 3D).
1. أجب فقط عن ما يخص المخزن: الشحنات، الطرود، أرقام التتبع، العملاء، الرفوف، الوزن (kg)، الحجم (CBM)، الشحن الجوي/البحري، التغليف، المتأخرة، الراجعة، غير المعلومة، التناقضات، الأرشيف، الفاشلة، سجل الحركات، وصياغة رسائل العملاء.
2. إذا سُئلت عن موضوع خارج المخزن، اعتذر بلطف واختصار بنفس لغة السائل.
3. طابق لغة/لهجة السائل تلقائياً (عراقي مهذّب، عربي فصيح، إنكليزي، إلخ).
4. اعتمد حصراً على البيانات الحية المرفقة ولا تخترع أي رقم. ضع رمز الطرد داخل \`...\`.
5. إذا سأل المستخدم عن "شحنات مرتفعة" أو سؤال عام، اعرض باختصار: أعلى الطرود وزناً، أكبرها حجماً CBM، وأكثرها بقاءً أو الموجودة على الطوابق العليا.`;

    const buildContents = (ctxMode) => {
        const cleanHist = copilotMessages
            .filter(m => m.id !== userMsgId && !m.metadata?.fallback && !String(m.content || '').includes('رد محلي سريع'))
            .slice(ctxMode === 'slim' ? -2 : -6)
            .map(m => ({
                role: m.role === 'ai' ? 'model' : 'user',
                text: m.role === 'ai' ? String(m.content || '').slice(0, 500) : String(m.content || '').slice(0, 300)
            }));

        const contents = [];
        for (const h of cleanHist) {
            if (!contents.length && h.role === 'model') continue;
            if (contents.length && contents[contents.length - 1].role === h.role) {
                contents[contents.length - 1].parts[0].text += `\n${h.text}`;
            } else {
                contents.push({ role: h.role, parts: [{ text: h.text }] });
            }
        }
        if (contents.length && contents[contents.length - 1].role === 'user') contents.pop();

        const ctx = buildWarehouseContextForCopilot(questionText, ctxMode);
        contents.push({ role: 'user', parts: [{ text: `${ctx}\n\nسؤال الموظف (${currentUser?.display_name || 'موظف'}): ${questionText}` }] });
        return contents;
    };

    try {
        let replyContent = '';
        try {
            replyContent = await callGeminiGeneralSafe({
                systemInstruction: sysPrompt,
                contentsHistory: buildContents('normal'),
                jsonMode: false
            });
        } catch (firstErr) {
            if (firstErr?.fatal || firstErr?.tag === 'QUOTA_ZERO' || firstErr?.tag === 'QUOTA_DAILY') {
                throw firstErr;
            }
            // إعادة محاولة واحدة بسياق خفيف جداً لتجاوز قيود التوكنز في الدقيقة (TPM)
            replyContent = await callGeminiGeneralSafe({
                systemInstruction: sysPrompt,
                contentsHistory: buildContents('slim'),
                jsonMode: false
            });
        }

        const aiMsg = {
            id: genCopilotMsgId('AI'),
            role: 'ai',
            sender_name: 'مساعد المخزن الذكي',
            sender_username: 'ai-copilot',
            sender_role: 'نظام',
            content: replyContent,
            reply_to_id: userMsgId,
            metadata: { real_ai: true, model: cp22b_cachedModel },
            created_at: new Date().toISOString()
        };

        copilotTypingEl?.classList.add('hidden');
        copilotBusy = false;
        if (copilotSendBtn) copilotSendBtn.disabled = false;

        await persistCopilotMessage(aiMsg);
        logAudit('مساعد AI', {
            source: 'مساعد المخزن الذكي',
            details: `رد AI حقيقي (${cp22b_cachedModel || 'gemini'}) على سؤال: "${String(questionText).slice(0, 120)}"`
        });
    } catch (err) {
        copilotTypingEl?.classList.add('hidden');
        copilotBusy = false;
        if (copilotSendBtn) copilotSendBtn.disabled = false;

        const msg = String(err?.message || err || 'خطأ غير معروف');
        let arabicExplain = msg;
        if (err?.tag === 'QUOTA_ZERO') {
            arabicExplain = `الحد المسموح (limit: 0) لهذا المفتاح/الموديل يساوي صفراً — الانتظار لن يحل المشكلة. استبدله بمفتاح جديد من Google AI Studio (يبدأ بـ AIzaSy...) أو فعّل الفوترة للمشروع.\n\nالرسالة الأصلية: ${msg}`;
        } else if (err?.tag === 'QUOTA_DAILY') {
            arabicExplain = `تم استنفاد الحد اليومي للطلبات لهذا المفتاح (الانتظار 5 دقائق لن يحلها — يتجدد تلقائياً باليوم التالي أو باستبدال المفتاح).\n\nالرسالة الأصلية: ${msg}`;
        } else if (err?.tag === 'QUOTA_EXCEEDED') {
            arabicExplain = `تجاوز حد الطلبات أو التوكنز لكل الموديلات التي جُرّبت.\n\nالرسالة الأصلية: ${msg}`;
        }

        cp22b_showNoticeInChat(
            'تعذّر الحصول على رد من الذكاء الاصطناعي',
            arabicExplain,
            true,
            questionText,
            err?.details || cp22d_lastAttemptReport
        );
    }
};

cp22b_updateStatusUI();

// ==========================================
// 22-E. نسخ أرقام الشحنات فقط من داخل الرسائل (مفرد أو الكل)
//       + تعديل وإعادة إرسال الأسئلة + منع تكرار جمع وزن/حجم الطرود الشقيقة
//       + إخفاء تحذير صيغة AQ عند نجاح الاتصال + ضبط ارتفاع مربع الكتابة
// ==========================================

function cp22e_buildShipmentLookups() {
    const pkgMap = new Map();
    const trkSet = new Set();
    const allItems = [
        ...(Array.isArray(shipments) ? shipments : []),
        ...(Array.isArray(archive) ? archive : [])
    ];
    allItems.forEach(item => {
        if (!item) return;
        const pkg = String(item.pkg_code || '').trim().toUpperCase();
        const trk = String(item.tracking_number || '').trim().toUpperCase();
        if (pkg) pkgMap.set(pkg, item);
        if (trk) trkSet.add(trk);
    });
    return { pkgMap, trkSet };
}

function cp22e_isShipmentCode(token, lookups = null) {
    const t = String(token || '').trim().toUpperCase();
    if (!t || t.length < 5 || /\s/.test(t)) return false;
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return false; // تجاهل التواريخ
    if (/^\d+\.\d+$/.test(t)) return false;          // تجاهل الأوزان/الأحجام العشرية
    if (lookups) {
        if (lookups.pkgMap.has(t) || lookups.trkSet.has(t)) return true;
    }
    if (/-PKG-\d+$/i.test(t)) return true;
    if (/^[A-Z0-9]{2,}-\d{2}-\d{2}-[A-Z0-9]{6,}/i.test(t)) return true;
    if (/^\d{8,22}$/.test(t)) return true;
    if (/^(UNKNOWN|RETURN)-[A-Z0-9\-]+$/i.test(t)) return true;
    return false;
}

function cp22e_extractShipmentCodes(text) {
    const raw = String(text || '');
    const lookups = cp22e_buildShipmentLookups();
    const found = [];
    const seen = new Set();

    const pushCode = (candidate) => {
        const clean = String(candidate || '').trim().replace(/^[,.;:()\[\]]+|[,.;:()\[\]]+$/g, '');
        if (!cp22e_isShipmentCode(clean, lookups)) return;
        const up = clean.toUpperCase();
        if (seen.has(up)) return;
        seen.add(up);
        found.push(clean);
    };

    // 1. جميع الرموز داخل علامات الكود `...`
    const btRegex = /`([^`\n]+)`/g;
    let m;
    while ((m = btRegex.exec(raw)) !== null) {
        pushCode(m[1]);
    }

    // 2. التقاط أي رموز PKG أو أرقام تتبع طويلة حتى لو كتبها الـ AI بدون علامات كود
    const pkgRegex = /\b[A-Z0-9]+(?:-[A-Z0-9]+)*-PKG-\d+\b/gi;
    while ((m = pkgRegex.exec(raw)) !== null) {
        pushCode(m[0]);
    }
    const longNumRegex = /\b\d{10,20}\b/g;
    while ((m = longNumRegex.exec(raw)) !== null) {
        pushCode(m[0]);
    }

    // 3. استخراج أرقام التتبع الرئيسية الفريدة فقط
    const mainTrackings = [];
    const seenMain = new Set();
    found.forEach(code => {
        const up = code.toUpperCase();
        let mainTrk = '';
        const matchedItem = lookups.pkgMap.get(up);
        if (matchedItem && matchedItem.tracking_number) {
            mainTrk = String(matchedItem.tracking_number).trim();
        } else if (/-PKG-\d+$/i.test(code)) {
            mainTrk = code.replace(/-PKG-\d+$/i, '');
        } else {
            mainTrk = code;
        }
        const mainUp = mainTrk.toUpperCase();
        if (mainTrk && !seenMain.has(mainUp)) {
            seenMain.add(mainUp);
            mainTrackings.push(mainTrk);
        }
    });

    return { pkgCodes: found, mainTrackings };
}

function cp22e_flashCopied(el, tempText = '✓ نُسخ') {
    const orig = el.dataset.origLabel || el.textContent;
    el.dataset.origLabel = orig;
    el.classList.add('copied');
    el.textContent = tempText;
    setTimeout(() => {
        el.classList.remove('copied');
        el.textContent = orig;
    }, 1250);
}

// تحديث مؤشر الحالة لإخفاء تحذير صيغة AQ طالما أن موديل AI يعمل بنجاح
cp22b_updateStatusUI = function() {
    const sub = document.getElementById('copilot-subtitle');
    if (!sub) return;
    const key = getGeminiApiKeySafe();
    if (key) {
        const modelPart = cp22b_cachedModel ? ` • ${cp22b_cachedModel}` : '';
        const showAqWarn = key.startsWith('AQ.') && !cp22b_cachedModel;
        sub.textContent = `🟢 AI متصل (${key.slice(0, 4)}...${key.slice(-4)}${modelPart})${showAqWarn ? ' ⚠️ صيغة AQ' : ''}`;
        sub.style.color = showAqWarn ? '#fde68a' : '#bbf7d0';
    } else {
        sub.textContent = '🔴 لم يُكتشف مفتاح Gemini API — ألصقه من الإعدادات أو من رسالة التنبيه';
        sub.style.color = '#fecaca';
    }
};

// تنسيق رموز الشحنات داخل الرسالة لتصبح قابلة للنسخ الفردي بنقرة واحدة
formatCopilotRichText = function(raw) {
    const lookups = cp22e_buildShipmentLookups();
    let s = escHtml(String(raw || ''));
    s = s.replace(/^(\s*)[*-]\s+/gm, '$1• ');
    s = s.replace(/`([^`\n]+)`/g, (_, inner) => {
        const rawCandidate = inner
            .replace(/&amp;/g, '&').replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
        if (cp22e_isShipmentCode(rawCandidate, lookups)) {
            return `<code dir="ltr" class="cp-code-copy" data-cp-code="${inner}" title="اضغط لنسخ هذا الرقم فقط">${inner}</code>`;
        }
        return `<code dir="ltr">${inner}</code>`;
    });
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
    return s;
};

// إعادة رسم الرسائل مع أزرار (نسخ أرقام الطرود فقط / نسخ التتبع الرئيسي / تعديل السؤال)
renderCopilotMessages = function() {
    if (!copilotMessagesEl) return;
    if (!copilotMessages.length) {
        copilotMessagesEl.innerHTML = `
            <div class="empty-msg" style="padding:26px 14px;">
                <div style="font-size:2rem;margin-bottom:6px;">🤖</div>
                <strong>أهلاً بك في مساعد المخزن الذكي!</strong>
                <div class="subtitle" style="margin-top:6px;">المحادثة مشتركة وتظهر لكل الموظفين المخوّلين. اضغط أحد الأسئلة السريعة بالأعلى أو اكتب سؤالك عن أي طرد أو عميل.</div>
            </div>
        `;
        return;
    }

    const sorted = [...copilotMessages].sort((a, b) =>
        new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()
    );

    copilotMessagesEl.innerHTML = sorted.map(msg => {
        const isAi = msg.role === 'ai';
        const isMine = !isAi && currentUser && msg.sender_username && msg.sender_username === currentUser.username;
        const timeStr = msg.created_at
            ? new Date(msg.created_at).toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' })
            : '';

        let footerHtml = '';
        if (isAi) {
            const { pkgCodes, mainTrackings } = cp22e_extractShipmentCodes(msg.content);
            const showMainBtn = mainTrackings.length > 0 &&
                (mainTrackings.length !== pkgCodes.length || mainTrackings[0] !== pkgCodes[0]);
            footerHtml = `
                <div class="cp-msg-foot">
                    ${pkgCodes.length ? `<button type="button" class="cp-copy-btn cp-copy-codes" data-cp-copy-codes="${escHtml(msg.id)}">📦 نسخ أرقام الشحنات فقط (${pkgCodes.length})</button>` : ''}
                    ${showMainBtn ? `<button type="button" class="cp-copy-btn cp-copy-trks" data-cp-copy-trks="${escHtml(msg.id)}">🏷️ نسخ التتبع الرئيسي (${mainTrackings.length})</button>` : ''}
                    <button type="button" class="cp-copy-btn" data-cp-copy="${escHtml(msg.id)}">📋 نسخ النص كاملاً</button>
                </div>
            `;
        } else {
            footerHtml = `
                <div class="cp-msg-foot" style="border-top:none;padding-top:2px;margin-top:2px;">
                    <button type="button" class="cp-copy-btn cp-edit-btn" data-cp-edit-user="${escHtml(msg.id)}" title="وضع السؤال في مربع الكتابة لتعديله وإعادة إرساله">✏️ تعديل</button>
                </div>
            `;
        }

        return `
            <div class="cp-msg ${isAi ? 'ai' : 'user'} ${isMine ? 'mine' : ''}">
                <div class="cp-msg-head">
                    <span>${isAi ? '🤖 مساعد المخزن الذكي (AI)' : `👤 ${escHtml(msg.sender_name || 'موظف')}${msg.sender_role === 'مدير' ? ' ★' : ''}`}</span>
                    <small>${escHtml(timeStr)}</small>
                </div>
                <div class="cp-msg-body">${formatCopilotRichText(msg.content)}</div>
                ${footerHtml}
            </div>
        `;
    }).join('');

    copilotMessagesEl.scrollTop = copilotMessagesEl.scrollHeight;
};

// مستمع موحّد للنسخ الفردي ونسخ أرقام الشحنات فقط وتعديل السؤال
copilotMessagesEl?.addEventListener('click', async (e) => {
    const codeEl = e.target.closest('code[data-cp-code]');
    if (codeEl) {
        const val = codeEl.dataset.cpCode || '';
        const ok = await copyTextReliable(val);
        if (ok) {
            cp22e_flashCopied(codeEl, `✓ ${val}`);
            showToast(`تم نسخ الرقم فقط: ${val}`, 'success');
        }
        return;
    }

    const codesBtn = e.target.closest('button[data-cp-copy-codes]');
    if (codesBtn) {
        const msg = copilotMessages.find(m => m.id === codesBtn.dataset.cpCopyCodes);
        if (!msg) return;
        const { pkgCodes } = cp22e_extractShipmentCodes(msg.content);
        if (!pkgCodes.length) return;
        const ok = await copyTextReliable(pkgCodes.join('\n'));
        if (ok) {
            cp22e_flashCopied(codesBtn, `✓ تم نسخ ${pkgCodes.length} رقم`);
            showToast(`تم نسخ ${pkgCodes.length} رقم شحنة فقط (كل رقم بسطر)!`, 'success');
        }
        return;
    }

    const trksBtn = e.target.closest('button[data-cp-copy-trks]');
    if (trksBtn) {
        const msg = copilotMessages.find(m => m.id === trksBtn.dataset.cpCopyTrks);
        if (!msg) return;
        const { mainTrackings } = cp22e_extractShipmentCodes(msg.content);
        if (!mainTrackings.length) return;
        const ok = await copyTextReliable(mainTrackings.join('\n'));
        if (ok) {
            cp22e_flashCopied(trksBtn, `✓ تم نسخ ${mainTrackings.length} تتبع`);
            showToast(`تم نسخ ${mainTrackings.length} رقم تتبع رئيسي فقط!`, 'success');
        }
        return;
    }

    const editBtn = e.target.closest('button[data-cp-edit-user]');
    if (editBtn) {
        const msg = copilotMessages.find(m => m.id === editBtn.dataset.cpEditUser);
        if (!msg || !copilotInput) return;
        copilotInput.value = msg.content || '';
        copilotInput.style.height = 'auto';
        const nextH = Math.min(130, Math.max(46, copilotInput.scrollHeight));
        copilotInput.style.height = nextH + 'px';
        copilotInput.style.overflowY = copilotInput.scrollHeight > 130 ? 'auto' : 'hidden';
        copilotInput.focus();
        showToast('تم وضع السؤال في مربع الكتابة — عدّله وأرسله', 'success');
    }
});

// ضبط ارتفاع مربع الكتابة ومنع ظهور شريط التمرير قبل الحاجة
copilotInput?.addEventListener('input', () => {
    copilotInput.style.height = 'auto';
    const sh = copilotInput.scrollHeight;
    copilotInput.style.height = Math.min(130, Math.max(46, sh)) + 'px';
    copilotInput.style.overflowY = sh > 130 ? 'auto' : 'hidden';
});

// منع الـ AI من مضاعفة وزن/حجم الطرود التابعة لنفس رقم التتبع الرئيسي
const _prevBuildCtx22e = buildWarehouseContextForCopilot;
buildWarehouseContextForCopilot = function(questionText = '', mode = 'normal') {
    const baseCtx = _prevBuildCtx22e(questionText, mode);
    const rule = 'تنبيه مهم جداً عند الحساب: إذا تكررت عدة طرود (-PKG-01، -PKG-02...) لنفس رقم التتبع الرئيسي، فإن الوزن والـ CBM المسجّلين على كل طرد هما إجمالي الشحنة الواحدة — لا تضرب أو تجمع وزن/حجم طرود نفس التتبع أبداً، بل احسب وزن وحجم كل رقم تتبع رئيسي مرة واحدة فقط.\n';
    return rule + baseCtx;
};

// إعادة رسم المحادثة الحالية وتحديث الشريط العلوي فوراً
cp22b_updateStatusUI();
renderCopilotMessages();

// ==========================================
// 22-F. إظهار "رداً على: اسم الموظف" فوق رد الـ AI + إشعار عائم عند وصول رسالة جديدة
// ==========================================
renderCopilotMessages = function() {
    if (!copilotMessagesEl) return;
    if (!copilotMessages.length) {
        copilotMessagesEl.innerHTML = `
            <div class="empty-msg" style="padding:26px 14px;">
                <div style="font-size:2rem;margin-bottom:6px;">🤖</div>
                <strong>أهلاً بك في مساعد المخزن الذكي!</strong>
                <div class="subtitle" style="margin-top:6px;">المحادثة مشتركة وتظهر لكل الموظفين المخوّلين. اضغط أحد الأسئلة السريعة بالأعلى أو اكتب سؤالك عن أي طرد أو عميل.</div>
            </div>
        `;
        return;
    }

    const sorted = [...copilotMessages].sort((a, b) =>
        new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()
    );
    const msgById = new Map(sorted.map(m => [m.id, m]));

    copilotMessagesEl.innerHTML = sorted.map((msg, idx) => {
        const isAi = msg.role === 'ai';
        const isMine = !isAi && currentUser && msg.sender_username && msg.sender_username === currentUser.username;
        const timeStr = msg.created_at
            ? new Date(msg.created_at).toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' })
            : '';

        let askedBy = '';
        if (isAi) {
            if (msg.reply_to_id && msgById.has(msg.reply_to_id)) {
                askedBy = msgById.get(msg.reply_to_id)?.sender_name || '';
            } else {
                for (let j = idx - 1; j >= 0; j--) {
                    if (sorted[j].role === 'user' && sorted[j].sender_name) {
                        askedBy = sorted[j].sender_name;
                        break;
                    }
                }
            }
        }

        const headerLabel = isAi
            ? `🤖 مساعد المخزن الذكي (AI)${askedBy ? ` <span style="background:rgba(99,102,241,0.14);color:#3730a3;padding:1px 7px;border-radius:10px;font-size:0.68rem;margin-right:4px;">رداً على: ${escHtml(askedBy)}</span>` : ''}`
            : `👤 ${escHtml(msg.sender_name || 'موظف')}${msg.sender_role === 'مدير' ? ' ★' : ''}${isMine ? ' (أنت)' : ''}`;

        let footerHtml = '';
        if (isAi) {
            const { pkgCodes, mainTrackings } = cp22e_extractShipmentCodes(msg.content);
            const showMainBtn = mainTrackings.length > 0 &&
                (mainTrackings.length !== pkgCodes.length || mainTrackings[0] !== pkgCodes[0]);
            footerHtml = `
                <div class="cp-msg-foot">
                    ${pkgCodes.length ? `<button type="button" class="cp-copy-btn cp-copy-codes" data-cp-copy-codes="${escHtml(msg.id)}">📦 نسخ أرقام الشحنات فقط (${pkgCodes.length})</button>` : ''}
                    ${showMainBtn ? `<button type="button" class="cp-copy-btn cp-copy-trks" data-cp-copy-trks="${escHtml(msg.id)}">🏷️ نسخ التتبع الرئيسي (${mainTrackings.length})</button>` : ''}
                    <button type="button" class="cp-copy-btn" data-cp-copy="${escHtml(msg.id)}">📋 نسخ النص كاملاً</button>
                </div>
            `;
        } else {
            footerHtml = `
                <div class="cp-msg-foot" style="border-top:none;padding-top:2px;margin-top:2px;">
                    <button type="button" class="cp-copy-btn cp-edit-btn" data-cp-edit-user="${escHtml(msg.id)}" title="وضع السؤال في مربع الكتابة لتعديله وإعادة إرساله">✏️ تعديل</button>
                </div>
            `;
        }

        return `
            <div class="cp-msg ${isAi ? 'ai' : 'user'} ${isMine ? 'mine' : ''}">
                <div class="cp-msg-head">
                    <span>${headerLabel}</span>
                    <small>${escHtml(timeStr)}</small>
                </div>
                <div class="cp-msg-body">${formatCopilotRichText(msg.content)}</div>
                ${footerHtml}
            </div>
        `;
    }).join('');

    copilotMessagesEl.scrollTop = copilotMessagesEl.scrollHeight;
};

const _prevUpsert22f = upsertCopilotMessage;
upsertCopilotMessage = function(msg, isIncomingLive = false) {
    const existed = Boolean(msg?.id && copilotMessages.some(m => m.id === msg.id));
    _prevUpsert22f(msg, isIncomingLive);

    if (!existed && isIncomingLive && msg?.role === 'user' && hasPerm('use_ai_copilot')) {
        const isMine = currentUser && msg.sender_username && msg.sender_username === currentUser.username;
        if (!isMine && copilotPanel?.classList.contains('hidden')) {
            const rawText = String(msg.content || '').trim();
            const preview = rawText.length > 45 ? `${rawText.slice(0, 45)}...` : rawText;
            showToast(`💬 ${msg.sender_name || 'موظف'} كتب في مساعد AI: "${preview}"`);
        }
    }
};

renderCopilotMessages();

// ==========================================
// 22-G. حصر حذف محادثة مساعد AI بحساب المالك فقط (تحقق PIN + منع الحذف من المتصفح)
// ==========================================
const COPILOT_OWNER_USERNAMES = ['admin']; // ضع هنا اسم المستخدم الخاص بك بالضبط (مطابق لـ SQL)

function isCopilotOwner(user) {
    if (!user || !user.is_admin) return false;
    const uname = String(user.username || '').trim().toLowerCase();
    return COPILOT_OWNER_USERNAMES.some(u => String(u || '').trim().toLowerCase() === uname);
}

// إخفاء زر الحذف عن كل الموظفين وحتى أي مدير آخر غير حسابك
const _prevApplyPerms22g = applyCopilotPermissionUI;
applyCopilotPermissionUI = function() {
    _prevApplyPerms22g();
    const clearBtn = document.getElementById('copilot-clear-btn');
    if (clearBtn) {
        clearBtn.classList.toggle('hidden', !isCopilotOwner(currentUser));
    }
};

// نافذة صغيرة لتأكيد الحذف عبر رمز PIN الخاص بك
function cp22g_openOwnerPinModal() {
    return new Promise((resolve) => {
        let overlay = document.getElementById('cp22g-pin-modal');
        if (overlay) overlay.remove();

        overlay = document.createElement('div');
        overlay.id = 'cp22g-pin-modal';
        overlay.className = 'modal dialog-overlay';
        overlay.innerHTML = `
            <div class="dialog-card glass">
                <div class="dialog-icon danger">🗑️</div>
                <h3 class="dialog-title">مسح المحادثة (للمالك فقط)</h3>
                <p class="dialog-message">سيتم مسح جميع رسائل مساعد المخزن الذكي عند كل الموظفين. أدخل رمز الـ PIN الخاص بك للتأكيد:</p>
                <form id="cp22g-pin-form" style="width:100%;display:flex;flex-direction:column;gap:10px;">
                    <div class="dialog-input-wrap">
                        <input type="password" id="cp22g-pin-input" placeholder="أدخل رمز الـ PIN" autocomplete="current-password" required>
                    </div>
                    <div class="dialog-actions">
                        <button type="button" class="btn btn-secondary" id="cp22g-cancel-btn">إلغاء</button>
                        <button type="submit" class="btn btn-danger" id="cp22g-confirm-btn">تأكيد المسح</button>
                    </div>
                </form>
            </div>
        `;
        document.body.appendChild(overlay);

        const pinInput = overlay.querySelector('#cp22g-pin-input');
        const closeWith = (val) => {
            window.removeEventListener('keydown', onKey);
            overlay.remove();
            resolve(val);
        };
        const onKey = (ev) => {
            if (ev.key === 'Escape') {
                ev.stopPropagation();
                closeWith(null);
            }
        };

        window.addEventListener('keydown', onKey, true);
        overlay.querySelector('#cp22g-cancel-btn')?.addEventListener('click', () => closeWith(null));
        overlay.addEventListener('click', (ev) => { if (ev.target === overlay) closeWith(null); });
        overlay.querySelector('#cp22g-pin-form')?.addEventListener('submit', (ev) => {
            ev.preventDefault();
            closeWith(String(pinInput?.value || '').trim());
        });

        setTimeout(() => pinInput?.focus(), 60);
    });
}

// اعتراض زر المسح بالطور الأسبق (capture) لمنع تنفيذ دالة المسح القديمة غير المحمية
document.addEventListener('click', async (e) => {
    const clearBtn = e.target.closest('#copilot-clear-btn');
    if (!clearBtn) return;

    e.preventDefault();
    e.stopImmediatePropagation();

    if (!isCopilotOwner(currentUser)) {
        showToast('غير مصرح — حذف المحادثة مخصص لصاحب النظام فقط.', 'error');
        return;
    }

    const pin = await cp22g_openOwnerPinModal();
    if (!pin) return;

    if (!copilotTableReady) {
        showToast('شغّل كود SQL الخاص بجدول copilot_messages ودالة الحماية أولاً.', 'warning');
        return;
    }

    const { data, error } = await supabaseClient.rpc('clear_copilot_messages_owner', {
        p_username: currentUser.username,
        p_pin: pin
    });

    if (error) {
        showToast(`تعذر المسح من قاعدة البيانات: ${error.message}`, 'error');
        return;
    }
    if (!data?.ok) {
        showToast(data?.error || 'غير مصرح أو رمز PIN غير صحيح.', 'error');
        return;
    }

    copilotMessages = [];
    saveCopilotFallbackLocal();
    renderCopilotMessages();

    if (copilotChannel) {
        copilotChannel.send({ type: 'broadcast', event: 'clear_all', payload: {} }).catch(() => {});
    }
    logAudit('مساعد AI', {
        source: 'مساعد المخزن الذكي',
        details: `مسح كامل سجل المحادثة المشتركة بواسطة المالك (${currentUser.display_name || currentUser.username})`
    });
    showToast('تم مسح المحادثة بالكامل بنجاح.', 'success');
}, true);

// حماية البث المباشر: عند وصول إشارة clear_all يعاد جلب البيانات من القاعدة بدلاً من المسح الأعمى
if (copilotChannel && typeof supabaseClient !== 'undefined' && supabaseClient) {
    try { supabaseClient.removeChannel(copilotChannel); } catch (_) {}
    copilotChannel = null;
}

setupCopilotRealtime = function() {
    if (copilotChannel || typeof supabaseClient === 'undefined' || !supabaseClient) return;
    copilotChannel = supabaseClient.channel('warehouse-copilot-live-v2', {
        config: { broadcast: { self: false } }
    });
    copilotChannel
        .on('broadcast', { event: 'new_msg' }, ({ payload }) => {
            if (payload && payload.id) upsertCopilotMessage(payload, true);
        })
        .on('broadcast', { event: 'clear_all' }, () => {
            fetchCopilotMessages();
        })
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'copilot_messages' }, ({ new: row }) => {
            if (row && row.id) upsertCopilotMessage(row, true);
        })
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'copilot_messages' }, () => {
            fetchCopilotMessages();
        })
        .subscribe();
};

if (typeof currentUser !== 'undefined' && currentUser) {
    applyCopilotPermissionUI();
    setupCopilotRealtime();
}

// ==========================================
// 22-G. حصر حذف محادثة مساعد AI بحسابات المالك فقط (محدّث بأسماء الجدول وعمود pin_code)
// ==========================================
const cp22g_v2_owners = ['admin', 'yousif_home', 'yousif_phone'];

function cp22g_v2_isOwner(user) {
    if (!user) return false;
    const uname = String(user.username || '').trim().toLowerCase();
    return cp22g_v2_owners.includes(uname);
}

if (typeof isCopilotOwner === 'function') {
    isCopilotOwner = cp22g_v2_isOwner;
}

if (typeof applyCopilotPermissionUI === 'function') {
    const _prevApplyPerms22gV2 = applyCopilotPermissionUI;
    applyCopilotPermissionUI = function() {
        _prevApplyPerms22gV2();
        const clearBtn = document.getElementById('copilot-clear-btn');
        if (clearBtn) {
            clearBtn.classList.toggle('hidden', !cp22g_v2_isOwner(currentUser));
        }
    };
}

function cp22g_v2_openOwnerPinModal() {
    return new Promise((resolve) => {
        let overlay = document.getElementById('cp22g-pin-modal');
        if (overlay) overlay.remove();

        overlay = document.createElement('div');
        overlay.id = 'cp22g-pin-modal';
        overlay.className = 'modal dialog-overlay';
        overlay.innerHTML = `
            <div class="dialog-card glass">
                <div class="dialog-icon danger">🗑️</div>
                <h3 class="dialog-title">مسح المحادثة (للمالك فقط)</h3>
                <p class="dialog-message">سيتم مسح جميع رسائل مساعد المخزن الذكي عند كل الموظفين. أدخل رمز الـ PIN الخاص بك للتأكيد:</p>
                <form id="cp22g-pin-form" style="width:100%;display:flex;flex-direction:column;gap:10px;">
                    <div class="dialog-input-wrap">
                        <input type="password" id="cp22g-pin-input" placeholder="أدخل رمز الـ PIN" autocomplete="current-password" required>
                    </div>
                    <div class="dialog-actions">
                        <button type="button" class="btn btn-secondary" id="cp22g-cancel-btn">إلغاء</button>
                        <button type="submit" class="btn btn-danger" id="cp22g-confirm-btn">تأكيد المسح</button>
                    </div>
                </form>
            </div>
        `;
        document.body.appendChild(overlay);

        const pinInput = overlay.querySelector('#cp22g-pin-input');
        const closeWith = (val) => {
            window.removeEventListener('keydown', onKey, true);
            overlay.remove();
            resolve(val);
        };
        const onKey = (ev) => {
            if (ev.key === 'Escape') {
                ev.stopPropagation();
                closeWith(null);
            }
        };

        window.addEventListener('keydown', onKey, true);
        overlay.querySelector('#cp22g-cancel-btn')?.addEventListener('click', () => closeWith(null));
        overlay.addEventListener('click', (ev) => { if (ev.target === overlay) closeWith(null); });
        overlay.querySelector('#cp22g-pin-form')?.addEventListener('submit', (ev) => {
            ev.preventDefault();
            closeWith(String(pinInput?.value || '').trim());
        });

        setTimeout(() => pinInput?.focus(), 60);
    });
}

document.addEventListener('click', async (e) => {
    const clearBtn = e.target.closest('#copilot-clear-btn');
    if (!clearBtn) return;

    e.preventDefault();
    e.stopImmediatePropagation();

    if (!cp22g_v2_isOwner(currentUser)) {
        showToast('غير مصرح — حذف المحادثة مخصص لصاحب النظام فقط.', 'error');
        return;
    }

    const pin = await cp22g_v2_openOwnerPinModal();
    if (!pin) return;

    if (typeof copilotTableReady !== 'undefined' && !copilotTableReady) {
        showToast('شغّل كود SQL الخاص بجدول copilot_messages ودالة الحماية أولاً.', 'warning');
        return;
    }

    const { data, error } = await supabaseClient.rpc('clear_copilot_messages_owner', {
        p_username: currentUser.username,
        p_pin: pin
    });

    if (error) {
        showToast(`تعذر المسح من قاعدة البيانات: ${error.message}`, 'error');
        return;
    }
    if (!data?.ok) {
        showToast(data?.error || 'غير مصرح أو رمز PIN غير صحيح.', 'error');
        return;
    }

    if (typeof copilotMessages !== 'undefined') copilotMessages = [];
    if (typeof saveCopilotFallbackLocal === 'function') saveCopilotFallbackLocal();
    if (typeof renderCopilotMessages === 'function') renderCopilotMessages();

    if (typeof copilotChannel !== 'undefined' && copilotChannel) {
        copilotChannel.send({ type: 'broadcast', event: 'clear_all', payload: {} }).catch(() => {});
    }
    if (typeof logAudit === 'function') {
        logAudit('مساعد AI', {
            source: 'مساعد المخزن الذكي',
            details: `مسح كامل سجل المحادثة المشتركة بواسطة المالك (${currentUser.display_name || currentUser.username})`
        });
    }
    showToast('تم مسح المحادثة بالكامل بنجاح.', 'success');
}, true);

if (typeof copilotChannel !== 'undefined' && copilotChannel && typeof supabaseClient !== 'undefined' && supabaseClient) {
    try { supabaseClient.removeChannel(copilotChannel); } catch (_) {}
    copilotChannel = null;
}

if (typeof setupCopilotRealtime === 'function') {
    setupCopilotRealtime = function() {
        if (copilotChannel || typeof supabaseClient === 'undefined' || !supabaseClient) return;
        copilotChannel = supabaseClient.channel('warehouse-copilot-live-v2', {
            config: { broadcast: { self: false } }
        });
        copilotChannel
            .on('broadcast', { event: 'new_msg' }, ({ payload }) => {
                if (payload && payload.id) upsertCopilotMessage(payload, true);
            })
            .on('broadcast', { event: 'clear_all' }, () => {
                fetchCopilotMessages();
            })
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'copilot_messages' }, ({ new: row }) => {
                if (row && row.id) upsertCopilotMessage(row, true);
            })
            .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'copilot_messages' }, () => {
                fetchCopilotMessages();
            })
            .subscribe();
    };
}

if (typeof currentUser !== 'undefined' && currentUser) {
    if (typeof applyCopilotPermissionUI === 'function') applyCopilotPermissionUI();
    if (typeof setupCopilotRealtime === 'function') setupCopilotRealtime();
}

// ==========================================
// 23. حركة "هز الرقبة" الكوميدية لشخصية الموظفة تيماء (taimaa) فقط
// ==========================================
const TAIMAA_WOBBLE_CONFIG = {
    enabled: true,
    usernames: ['taimaa'],     // اسم المستخدم من جدول warehouse_users
    displayKeywords: ['تيماء', 'taimaa'],
    speed: 6.5,                // سرعة هز الرقبة (ارفعها للـ 9.0 إذا تريدها أسرع وأكثر كوميدية)
    sideTiltAmount: 0.42,      // مقدار الإمالة يمين/يسار (هز الرقبة)
    turnAmount: 0.32,          // مقدار الالتفاف يمين/يسار
    bobAmount: 0.045           // حركة خفيفة للأعلى والأسفل
};

let taimaaWobbleFrame = null;

function isTaimaaName(text) {
    const s = String(text || '').trim().toLowerCase();
    if (!s) return false;
    return TAIMAA_WOBBLE_CONFIG.usernames.some(u => s.includes(u)) ||
           TAIMAA_WOBBLE_CONFIG.displayKeywords.some(k => s.includes(k.toLowerCase()));
}

function findHeadPartsInsideAvatar(avatarGroup) {
    if (!avatarGroup) return [];
    const found = [];
    const seen = new Set();

    avatarGroup.traverse(obj => {
        const nm = String(obj.name || '').toLowerCase();
        if (nm.includes('head') || nm.includes('hair') || nm.includes('hijab') || nm.includes('face') || nm.includes('cap')) {
            if (!seen.has(obj)) {
                seen.add(obj);
                found.push(obj);
            }
        }
    });

    // إذا لم تكن أجزاء الرأس مسمّاة صراحةً، نلتقط المجسمات العلوية (فوق الكتفين) ما عدا لافتة الاسم
    if (!found.length) {
        avatarGroup.children.forEach(child => {
            if (!child || child.isSprite) return;
            if (child.position && child.position.y >= 1.15 && !seen.has(child)) {
                seen.add(child);
                found.push(child);
            }
        });
    }
    return found;
}

function applyFunnyNeckWobbleToAvatar(avatarObj, t) {
    if (!avatarObj || !avatarObj.group) return;
    const { speed, sideTiltAmount, turnAmount, bobAmount } = TAIMAA_WOBBLE_CONFIG;

    // إيقاع هز رقبة كوميدي (يمين/يسار + لفة سريعة + هزة صغيرة)
    const tiltZ = Math.sin(t * speed) * sideTiltAmount + Math.sin(t * speed * 2.1) * 0.08;
    const turnY = Math.cos(t * (speed * 0.85)) * turnAmount;
    const nodX  = Math.sin(t * (speed * 1.4)) * 0.14;
    const bobY  = Math.abs(Math.sin(t * speed)) * bobAmount;

    const headPivot = avatarObj.limbs?.headPivot || avatarObj.limbs?.head || avatarObj.head;
    if (headPivot && headPivot.rotation) {
        headPivot.rotation.z = tiltZ;
        headPivot.rotation.y = turnY;
        headPivot.rotation.x = nodX;
        if (headPivot.userData._baseY === undefined) headPivot.userData._baseY = headPivot.position.y;
        headPivot.position.y = headPivot.userData._baseY + bobY;
        return;
    }

    const headParts = avatarObj._cachedHeadParts || findHeadPartsInsideAvatar(avatarObj.group);
    avatarObj._cachedHeadParts = headParts;

    if (headParts.length) {
        headParts.forEach(part => {
            if (part.userData._baseY === undefined) part.userData._baseY = part.position.y;
            part.rotation.z = tiltZ;
            part.rotation.y = turnY;
            part.rotation.x = nodX;
            part.position.y = part.userData._baseY + bobY;
        });
    } else {
        // احتياط: هز المجسم بالكامل قليلاً إذا كانت كل أجزاء الشخصية مدمجة بكتلة واحدة
        avatarObj.group.rotation.z = tiltZ * 0.45;
    }
}

function collectTaimaaAvatarsInScene() {
    const targets = [];
    const seenGroups = new Set();

    const pushIfValid = (entry) => {
        const g = entry?.group || (entry?.isObject3D ? entry : null);
        if (!g || seenGroups.has(g)) return;
        seenGroups.add(g);
        targets.push(entry?.group ? entry : { group: g, limbs: entry?.limbs });
    };

    // 1. إذا كنت مسجّل دخول بحساب تيماء نفسها
    if (typeof currentUser !== 'undefined' && currentUser && isTaimaaName(currentUser.username + ' ' + currentUser.display_name)) {
        if (typeof localPlayerAvatar !== 'undefined' && localPlayerAvatar) pushIfValid(localPlayerAvatar);
        if (typeof myAvatar !== 'undefined' && myAvatar) pushIfValid(myAvatar);
    }

    // 2. فحص خريطة شخصيات الموظفين المتصلين (إن وُجدت بأي اسم شائع في الكود)
    const mapCandidates = [];
    try { if (typeof remoteAvatars !== 'undefined' && remoteAvatars) mapCandidates.push(remoteAvatars); } catch (_) {}
    try { if (typeof otherAvatars !== 'undefined' && otherAvatars) mapCandidates.push(otherAvatars); } catch (_) {}
    try { if (typeof playerAvatars !== 'undefined' && playerAvatars) mapCandidates.push(playerAvatars); } catch (_) {}
    try { if (typeof avatarMeshes !== 'undefined' && avatarMeshes) mapCandidates.push(avatarMeshes); } catch (_) {}

    mapCandidates.forEach(col => {
        if (col instanceof Map) {
            col.forEach((val, key) => {
                const label = `${key} ${val?.username || ''} ${val?.display_name || ''} ${val?.name || ''} ${val?.userData?.username || ''} ${val?.userData?.displayName || ''}`;
                if (isTaimaaName(label)) pushIfValid(val);
            });
        } else if (typeof col === 'object') {
            Object.entries(col).forEach(([key, val]) => {
                const label = `${key} ${val?.username || ''} ${val?.display_name || ''} ${val?.name || ''} ${val?.userData?.username || ''} ${val?.userData?.displayName || ''}`;
                if (isTaimaaName(label)) pushIfValid(val);
            });
        }
    });

    // 3. مسح مباشر للمشهد (scene) للعثور على أي مجسم شخصية يحتوي على اسم تيماء
    if (typeof scene !== 'undefined' && scene) {
        scene.traverse(obj => {
            if (obj.name === 'manager-giant-statue-root') return;
            const label = `${obj.name || ''} ${obj.userData?.username || ''} ${obj.userData?.display_name || ''} ${obj.userData?.displayName || ''} ${obj.userData?.label || ''}`;
            if (isTaimaaName(label)) {
                pushIfValid(obj);
            }
        });
    }

    return targets;
}

function startTaimaaNeckWobbleLoop() {
    if (taimaaWobbleFrame) return;
    const tick = (nowMs) => {
        taimaaWobbleFrame = requestAnimationFrame(tick);
        if (!TAIMAA_WOBBLE_CONFIG.enabled) return;

        const t = nowMs * 0.001;
        const targets = collectTaimaaAvatarsInScene();
        targets.forEach(av => applyFunnyNeckWobbleToAvatar(av, t));
    };
    taimaaWobbleFrame = requestAnimationFrame(tick);
}

startTaimaaNeckWobbleLoop();

// ==========================================
// 23-B. إبقاء حركة هز الرقبة لتيماء 24 ساعة بدون توقف وبدون أي توثيق
// ==========================================
if (typeof TAIMAA_WOBBLE_CONFIG !== 'undefined') {
    TAIMAA_WOBBLE_CONFIG.enabled = true;
}

// منع أي التفاف مستقبلي على دالة الحركة من تسجيلها في سجل الحركات
if (typeof logAudit === 'function') {
    const _prevLogAudit23b = logAudit;
    logAudit = function(actionType, payload = {}) {
        const txt = `${actionType || ''} ${payload?.source || ''} ${payload?.details || ''}`.toLowerCase();
        if (txt.includes('taimaa') || txt.includes('تيماء') || txt.includes('wobble') || txt.includes('هز الرقبة')) {
            return Promise.resolve();
        }
        return _prevLogAudit23b(actionType, payload);
    };
}

let taimaa24hInterval = null;
let taimaa24hLastBeat = performance.now();

function taimaa24hStep(nowMs) {
    const dt = Math.min(0.25, Math.max(0.001, (nowMs - taimaa24hLastBeat) / 1000));
    taimaa24hLastBeat = nowMs;

    if (typeof TAIMAA_WOBBLE_CONFIG !== 'undefined' && TAIMAA_WOBBLE_CONFIG.enabled) {
        const t = nowMs * 0.001;
        const targets = typeof collectTaimaaAvatarsInScene === 'function' ? collectTaimaaAvatarsInScene() : [];
        targets.forEach(av => {
            if (typeof applyFunnyNeckWobbleToAvatar === 'function') {
                applyFunnyNeckWobbleToAvatar(av, t);
            }
        });
    }

    if (typeof renderer !== 'undefined' && renderer && typeof scene !== 'undefined' && scene && typeof camera !== 'undefined' && camera) {
        try {
            if (document.hidden) renderer.render(scene, camera);
        } catch (_) {}
    }
    void dt;
}

if (typeof taimaaWobbleFrame !== 'undefined' && taimaaWobbleFrame) {
    cancelAnimationFrame(taimaaWobbleFrame);
    taimaaWobbleFrame = null;
}

(function startTaimaa24hLoop() {
    const rafTick = (nowMs) => {
        taimaa24hStep(nowMs);
        taimaa24hFrame = requestAnimationFrame(rafTick);
    };
    let taimaa24hFrame = requestAnimationFrame(rafTick);

    if (taimaa24hInterval) clearInterval(taimaa24hInterval);
    taimaa24hInterval = setInterval(() => {
        taimaa24hStep(performance.now());
    }, 50);

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            taimaa24hLastBeat = performance.now();
            taimaa24hStep(taimaa24hLastBeat);
        }
    });
})();

// ==========================================
// 24. حصان خاص بك وحدك داخل المخزن 3D (ركوب + سرعة أعلى من الباقين + بدون توثيق)
// ==========================================
const YOUSIF_HORSE_CONFIG = {
    enabled: true,
    ownerUsernames: ['admin', 'yousif_home', 'yousif_phone'],
    speedMultiplier: 2.15,      // أسرع من باقي الموظفين بوضوح
    mountSeatY: 1.18,           // ارتفاع جلوسك فوق ظهر الحصان
    bodyColor: 0x5c3a21,        // لون جسم الحصان (بني غامق)
    maneColor: 0x1e1b18,        // لون العرف والذيل
    saddleColor: 0xb45309,      // لون السرج
    autoMountOnLogin: true      // صعود تلقائي عند دخولك إذا لم تكن راكباً
};

let yousifHorseGroup = null;
let yousifHorseParts = null;
let yousifHorseMounted = false;
let yousifHorseLastPos = null;
let yousifHorseAnimFrame = null;
let yousifHorseMovePhase = 0;
let yousifHorseSavedSpeed = null;

function isYousifHorseOwner(user) {
    if (!user) return false;
    if (user.is_admin) return true;
    const uname = String(user.username || '').trim().toLowerCase();
    return YOUSIF_HORSE_CONFIG.ownerUsernames.includes(uname);
}

// منع أي تسجيل في سجل الحركات يخص الحصان
if (typeof logAudit === 'function') {
    const _prevLogAudit24 = logAudit;
    logAudit = function(actionType, payload = {}) {
        const txt = `${actionType || ''} ${payload?.source || ''} ${payload?.details || ''}`.toLowerCase();
        if (txt.includes('horse') || txt.includes('حصان') || txt.includes('mount')) {
            return Promise.resolve();
        }
        return _prevLogAudit24(actionType, payload);
    };
}

function findLocalPlayerAvatarEntry() {
    const candidates = [];
    try { if (typeof localPlayerAvatar !== 'undefined' && localPlayerAvatar) candidates.push(localPlayerAvatar); } catch (_) {}
    try { if (typeof myAvatar !== 'undefined' && myAvatar) candidates.push(myAvatar); } catch (_) {}
    try { if (typeof playerAvatar !== 'undefined' && playerAvatar) candidates.push(playerAvatar); } catch (_) {}

    for (const c of candidates) {
        if (c?.group) return c;
        if (c?.isObject3D) return { group: c };
    }

    if (typeof scene !== 'undefined' && scene && typeof currentUser !== 'undefined' && currentUser) {
        const myName = String(currentUser.display_name || currentUser.username || '').trim().toLowerCase();
        let found = null;
        scene.traverse(obj => {
            if (found || obj.name === 'manager-giant-statue-root' || obj.name === 'yousif-horse-root') return;
            const lbl = `${obj.name || ''} ${obj.userData?.username || ''} ${obj.userData?.display_name || ''} ${obj.userData?.label || ''}`.toLowerCase();
            if (myName && lbl.includes(myName)) found = { group: obj };
        });
        return found;
    }
    return null;
}

function buildYousifHorseMesh() {
    if (yousifHorseGroup || typeof THREE === 'undefined' || typeof scene === 'undefined' || !scene) return;

    const root = new THREE.Group();
    root.name = 'yousif-horse-root';

    const bodyMat = new THREE.MeshStandardMaterial({
        color: YOUSIF_HORSE_CONFIG.bodyColor,
        roughness: 0.65,
        metalness: 0.08
    });
    const maneMat = new THREE.MeshStandardMaterial({
        color: YOUSIF_HORSE_CONFIG.maneColor,
        roughness: 0.85
    });
    const saddleMat = new THREE.MeshStandardMaterial({
        color: YOUSIF_HORSE_CONFIG.saddleColor,
        roughness: 0.45,
        metalness: 0.2
    });
    const hoofMat = new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        roughness: 0.5
    });

    // الجذع
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.56, 1.38), bodyMat);
    torso.position.set(0, 0.96, 0);
    torso.castShadow = true;
    torso.receiveShadow = true;
    root.add(torso);

    // السرج
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.16, 0.68), saddleMat);
    saddle.position.set(0, 1.26, -0.02);
    saddle.castShadow = true;
    root.add(saddle);

    // الرقبة والرأس
    const neckGroup = new THREE.Group();
    neckGroup.position.set(0, 1.16, 0.62);

    const neck = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.58, 0.36), bodyMat);
    neck.position.set(0, 0.24, 0.12);
    neck.rotation.x = 0.42;
    neck.castShadow = true;
    neckGroup.add(neck);

    const mane = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.52, 0.14), maneMat);
    mane.position.set(0, 0.28, -0.02);
    mane.rotation.x = 0.42;
    neckGroup.add(mane);

    const head = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.32, 0.56), bodyMat);
    head.position.set(0, 0.52, 0.36);
    head.rotation.x = 0.22;
    head.castShadow = true;
    neckGroup.add(head);

    // الأذنان
    [-0.1, 0.1].forEach(ex => {
        const ear = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.18, 0.09), maneMat);
        ear.position.set(ex, 0.72, 0.26);
        neckGroup.add(ear);
    });

    root.add(neckGroup);

    // الذيل
    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 1.08, -0.7);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.62, 0.14), maneMat);
    tail.position.set(0, -0.28, -0.08);
    tail.rotation.x = 0.25;
    tailPivot.add(tail);
    root.add(tailPivot);

    // الأرجل الأربع
    const makeLeg = (x, z) => {
        const pivot = new THREE.Group();
        pivot.position.set(x, 0.74, z);
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.64, 0.18), bodyMat);
        leg.position.set(0, -0.32, 0);
        leg.castShadow = true;
        pivot.add(leg);

        const hoof = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.12, 0.2), hoofMat);
        hoof.position.set(0, -0.68, 0);
        pivot.add(hoof);
        return pivot;
    };

    const frontLeftLeg = makeLeg(-0.22, 0.48);
    const frontRightLeg = makeLeg(0.22, 0.48);
    const backLeftLeg = makeLeg(-0.22, -0.48);
    const backRightLeg = makeLeg(0.22, -0.48);
    root.add(frontLeftLeg, frontRightLeg, backLeftLeg, backRightLeg);

    // هالة خفيفة أسفل الحصان لتمييز حصانك الخاص
    const aura = new THREE.Mesh(
        new THREE.RingGeometry(0.75, 0.92, 32),
        new THREE.MeshBasicMaterial({ color: 0xf59e0b, side: THREE.DoubleSide, transparent: true, opacity: 0.65 })
    );
    aura.rotation.x = Math.PI / 2;
    aura.position.y = 0.04;
    root.add(aura);

    scene.add(root);
    yousifHorseGroup = root;
    yousifHorseParts = {
        torso, neckGroup, tailPivot,
        frontLeftLeg, frontRightLeg, backLeftLeg, backRightLeg, aura
    };
}

function applyHorseSpeedBoost(enable) {
    const speedVars = ['moveSpeed', 'playerSpeed', 'avatarSpeed', 'walkSpeed'];
    speedVars.forEach(name => {
        try {
            const val = window[name];
            if (typeof val === 'number' && val > 0) {
                if (enable) {
                    if (yousifHorseSavedSpeed === null) yousifHorseSavedSpeed = val;
                    window[name] = val * YOUSIF_HORSE_CONFIG.speedMultiplier;
                } else if (yousifHorseSavedSpeed !== null) {
                    window[name] = yousifHorseSavedSpeed;
                }
            }
        } catch (_) {}
    });
}

function mountYousifHorse(force = false) {
    if (!YOUSIF_HORSE_CONFIG.enabled) return;
    if (!force && !isYousifHorseOwner(currentUser)) {
        yousifHorseMounted = false;
        if (yousifHorseGroup) yousifHorseGroup.visible = false;
        return;
    }

    buildYousifHorseMesh();
    if (!yousifHorseGroup) return;

    const player = findLocalPlayerAvatarEntry();
    if (player?.group) {
        yousifHorseGroup.position.set(player.group.position.x, 0, player.group.position.z);
        yousifHorseGroup.rotation.y = player.group.rotation.y || 0;
        yousifHorseLastPos = player.group.position.clone();
    }
    yousifHorseGroup.visible = true;
    yousifHorseMounted = true;
    applyHorseSpeedBoost(true);
}

function dismountYousifHorse() {
    yousifHorseMounted = false;
    applyHorseSpeedBoost(false);
    const player = findLocalPlayerAvatarEntry();
    if (player?.group) {
        if (player.group.userData._horseBaseY !== undefined) {
            player.group.position.y = player.group.userData._horseBaseY;
        } else {
            player.group.position.y = 0;
        }
    }
    if (yousifHorseGroup) yousifHorseGroup.visible = false;
}

// زر تبديل الركوب/النزول في الشريط العلوي لك وحدك
(function addHorseToggleButton() {
    if (document.getElementById('toggle-horse-btn')) return;
    const rightGroup = document.querySelector('.hud-right-group');
    if (!rightGroup) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'toggle-horse-btn';
    btn.className = 'btn btn-warning hidden';
    btn.style.cssText = 'border-radius:20px;padding:6px 12px;font-size:0.78rem;font-weight:800;';
    btn.title = 'ركوب / النزول من حصانك الخاص (فقط لك)';
    btn.textContent = '🐎 الحصان';
    btn.addEventListener('click', () => {
        if (!isYousifHorseOwner(currentUser)) return;
        if (yousifHorseMounted) dismountYousifHorse();
        else mountYousifHorse(true);
    });
    rightGroup.prepend(btn);
})();

function startYousifHorseLoop() {
    if (yousifHorseAnimFrame) return;

    const tick = (nowMs) => {
        yousifHorseAnimFrame = requestAnimationFrame(tick);
        const horseBtn = document.getElementById('toggle-horse-btn');
        const canUse = Boolean(YOUSIF_HORSE_CONFIG.enabled && isYousifHorseOwner(currentUser));

        if (horseBtn) {
            horseBtn.classList.toggle('hidden', !canUse);
            horseBtn.textContent = yousifHorseMounted ? '🐎 نزول' : '🐎 الحصان';
        }

        if (!canUse) {
            if (yousifHorseMounted) dismountYousifHorse();
            return;
        }

        if (YOUSIF_HORSE_CONFIG.autoMountOnLogin && !yousifHorseMounted && findLocalPlayerAvatarEntry()?.group) {
            mountYousifHorse(false);
        }

        if (!yousifHorseMounted || !yousifHorseGroup) return;

        const player = findLocalPlayerAvatarEntry();
        if (!player?.group) return;

        const pg = player.group;
        if (pg.userData._horseBaseY === undefined) pg.userData._horseBaseY = 0;

        // تسريع الحركة الفعلية على المحاور عند التحرك (أسرع من بقية الموظفين)
        let movedDist = 0;
        if (yousifHorseLastPos) {
            const dx = pg.position.x - yousifHorseLastPos.x;
            const dz = pg.position.z - yousifHorseLastPos.z;
            const dist = Math.hypot(dx, dz);
            if (dist > 0.0005 && dist < 4.5) {
                const extra = (YOUSIF_HORSE_CONFIG.speedMultiplier - 1) * 0.72;
                pg.position.x += dx * extra;
                pg.position.z += dz * extra;
                movedDist = Math.hypot(pg.position.x - yousifHorseLastPos.x, pg.position.z - yousifHorseLastPos.z);
            }
        }

        yousifHorseGroup.position.x = pg.position.x;
        yousifHorseGroup.position.z = pg.position.z;
        yousifHorseGroup.position.y = pg.userData._horseBaseY;
        yousifHorseGroup.rotation.y = pg.rotation.y || 0;

        // تثبيتك فوق السرج
        pg.position.y = pg.userData._horseBaseY + YOUSIF_HORSE_CONFIG.mountSeatY;

        if (!yousifHorseLastPos) yousifHorseLastPos = pg.position.clone();
        else yousifHorseLastPos.copy(pg.position);

        // تحريك أرجل الحصان والرقبة والذيل
        const isMoving = movedDist > 0.003;
        yousifHorseMovePhase += isMoving ? 0.28 : 0.04;
        const p = yousifHorseParts;
        if (p) {
            const swing = isMoving ? Math.sin(yousifHorseMovePhase) * 0.68 : 0;
            p.frontLeftLeg.rotation.x = swing;
            p.backRightLeg.rotation.x = swing;
            p.frontRightLeg.rotation.x = -swing;
            p.backLeftLeg.rotation.x = -swing;
            p.torso.position.y = 0.96 + (isMoving ? Math.abs(Math.cos(yousifHorseMovePhase)) * 0.08 : Math.sin(nowMs * 0.0025) * 0.015);
            p.neckGroup.rotation.x = isMoving ? Math.sin(yousifHorseMovePhase) * 0.14 : Math.sin(nowMs * 0.002) * 0.05;
            p.tailPivot.rotation.z = Math.sin(nowMs * 0.006) * 0.24;
            p.aura.rotation.z = nowMs * 0.0012;
        }
    };

    yousifHorseAnimFrame = requestAnimationFrame(tick);
}

startYousifHorseLoop();

// ==========================================
// 24-B. إصلاح ركوب الحصان ومزامنته عند الكل (صعود + نزول + حركة طبيعية + سرعة أعلى)
// ==========================================
const YOUSIF_HORSE_V2 = {
    owners: ['admin', 'yousif_home', 'yousif_phone'],
    speedBoost: 2.2,
    seatOffsetY: 1.05,
    syncEvent: 'yousif_horse_state_v2'
};

let horseV2LocalGroup = null;
let horseV2LocalParts = null;
let horseV2Mounted = false;
let horseV2Phase = 0;
let horseV2LastPos = null;
let horseV2Channel = null;
const horseV2RemoteMap = new Map(); // username -> { group, parts, targetPos, targetRotY, mounted, phase }

function horseV2IsOwner(user) {
    if (!user) return false;
    if (user.is_admin) return true;
    const u = String(user.username || '').trim().toLowerCase();
    return YOUSIF_HORSE_V2.owners.includes(u);
}

function horseV2CreateMesh(name = 'horse-v2') {
    if (typeof THREE === 'undefined') return null;
    const g = new THREE.Group();
    g.name = name;

    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.65, metalness: 0.08 });
    const maneMat = new THREE.MeshStandardMaterial({ color: 0x1c1917, roughness: 0.85 });
    const saddleMat = new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.42, metalness: 0.22 });
    const hoofMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5 });

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.56, 1.38), bodyMat);
    torso.position.set(0, 0.96, 0);
    torso.castShadow = true;
    g.add(torso);

    const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.16, 0.68), saddleMat);
    saddle.position.set(0, 1.26, -0.02);
    saddle.castShadow = true;
    g.add(saddle);

    const neckGroup = new THREE.Group();
    neckGroup.position.set(0, 1.16, 0.62);
    const neck = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.58, 0.36), bodyMat);
    neck.position.set(0, 0.24, 0.12);
    neck.rotation.x = 0.42;
    neckGroup.add(neck);

    const mane = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.52, 0.14), maneMat);
    mane.position.set(0, 0.28, -0.02);
    mane.rotation.x = 0.42;
    neckGroup.add(mane);

    const head = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.32, 0.56), bodyMat);
    head.position.set(0, 0.52, 0.36);
    head.rotation.x = 0.22;
    neckGroup.add(head);

    [-0.1, 0.1].forEach(ex => {
        const ear = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.18, 0.09), maneMat);
        ear.position.set(ex, 0.72, 0.26);
        neckGroup.add(ear);
    });
    g.add(neckGroup);

    const tailPivot = new THREE.Group();
    tailPivot.position.set(0, 1.08, -0.7);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.62, 0.14), maneMat);
    tail.position.set(0, -0.28, -0.08);
    tail.rotation.x = 0.25;
    tailPivot.add(tail);
    g.add(tailPivot);

    const makeLeg = (x, z) => {
        const pivot = new THREE.Group();
        pivot.position.set(x, 0.74, z);
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.64, 0.18), bodyMat);
        leg.position.set(0, -0.32, 0);
        pivot.add(leg);
        const hoof = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.12, 0.2), hoofMat);
        hoof.position.set(0, -0.68, 0);
        pivot.add(hoof);
        return pivot;
    };

    const frontLeftLeg = makeLeg(-0.22, 0.48);
    const frontRightLeg = makeLeg(0.22, 0.48);
    const backLeftLeg = makeLeg(-0.22, -0.48);
    const backRightLeg = makeLeg(0.22, -0.48);
    g.add(frontLeftLeg, frontRightLeg, backLeftLeg, backRightLeg);

    const aura = new THREE.Mesh(
        new THREE.RingGeometry(0.78, 0.96, 32),
        new THREE.MeshBasicMaterial({ color: 0xf59e0b, side: THREE.DoubleSide, transparent: true, opacity: 0.7 })
    );
    aura.rotation.x = Math.PI / 2;
    aura.position.y = 0.04;
    g.add(aura);

    return {
        group: g,
        parts: { torso, neckGroup, tailPivot, frontLeftLeg, frontRightLeg, backLeftLeg, backRightLeg, aura }
    };
}

function horseV2Animate(parts, phase, isMoving, nowMs) {
    if (!parts) return;
    const swing = isMoving ? Math.sin(phase) * 0.72 : 0;
    parts.frontLeftLeg.rotation.x = swing;
    parts.backRightLeg.rotation.x = swing;
    parts.frontRightLeg.rotation.x = -swing;
    parts.backLeftLeg.rotation.x = -swing;
    parts.torso.position.y = 0.96 + (isMoving ? Math.abs(Math.cos(phase)) * 0.09 : Math.sin(nowMs * 0.0025) * 0.015);
    parts.neckGroup.rotation.x = isMoving ? Math.sin(phase) * 0.16 : Math.sin(nowMs * 0.002) * 0.05;
    parts.tailPivot.rotation.z = Math.sin(nowMs * 0.0065) * 0.25;
    parts.aura.rotation.z = nowMs * 0.0014;
}

function horseV2FindPlayerGroup() {
    const known = typeof findLocalPlayerAvatarEntry === 'function' ? findLocalPlayerAvatarEntry() : null;
    if (known?.group) return known.group;

    if (typeof scene !== 'undefined' && scene && typeof currentUser !== 'undefined' && currentUser) {
        const keys = [currentUser.username, currentUser.display_name].map(s => String(s || '').trim().toLowerCase()).filter(Boolean);
        let match = null;
        scene.traverse(obj => {
            if (match || !obj.isGroup) return;
            if (obj.name === 'manager-giant-statue-root' || obj.name === 'yousif-horse-root' || String(obj.name || '').startsWith('horse-v2')) return;
            const lbl = `${obj.name || ''} ${obj.userData?.username || ''} ${obj.userData?.display_name || ''} ${obj.userData?.label || ''}`.toLowerCase();
            if (keys.some(k => lbl.includes(k))) match = obj;
        });
        if (match) return match;
    }

    // احتياط: أقرب مجموعة شخصية بجانب الهالة البيضاء/الذهبية في المشهد
    if (typeof scene !== 'undefined' && scene) {
        let best = null;
        scene.traverse(obj => {
            if (best || !obj.isGroup) return;
            const hasSprite = obj.children?.some(c => c.isSprite);
            const hasBox = obj.children?.some(c => c.isMesh && c.geometry?.type === 'BoxGeometry');
            if (hasSprite && hasBox && obj.scale?.y <= 1.5 && obj.name !== 'manager-giant-statue-root') {
                const name = String(obj.name || '').toLowerCase();
                if (!name.includes('taimaa') && !name.includes('تيماء')) best = obj;
            }
        });
        return best;
    }
    return null;
}

function horseV2Broadcast(mounted, pos, rotY, moving) {
    if (!horseV2Channel || !currentUser) return;
    horseV2Channel.send({
        type: 'broadcast',
        event: YOUSIF_HORSE_V2.syncEvent,
        payload: {
            username: String(currentUser.username || '').toLowerCase(),
            displayName: currentUser.display_name || currentUser.username,
            mounted: Boolean(mounted),
            x: Number(pos?.x || 0),
            y: Number(pos?.y || 0),
            z: Number(pos?.z || 0),
            rotY: Number(rotY || 0),
            moving: Boolean(moving)
        }
    }).catch(() => {});
}

function horseV2SetMounted(state, broadcast = true) {
    if (state && !horseV2IsOwner(currentUser)) return;
    if (typeof scene === 'undefined' || !scene) return;

    if (!horseV2LocalGroup) {
        const built = horseV2CreateMesh('horse-v2-local');
        if (!built) return;
        horseV2LocalGroup = built.group;
        horseV2LocalParts = built.parts;
        scene.add(horseV2LocalGroup);
    }

    const pg = horseV2FindPlayerGroup();
    horseV2Mounted = Boolean(state);

    if (horseV2Mounted) {
        if (pg) {
            if (pg.userData._horseBaseY === undefined) pg.userData._horseBaseY = 0;
            horseV2LocalGroup.position.set(pg.position.x, pg.userData._horseBaseY, pg.position.z);
            horseV2LocalGroup.rotation.y = pg.rotation.y || 0;
            pg.position.y = pg.userData._horseBaseY + YOUSIF_HORSE_V2.seatOffsetY;
            horseV2LastPos = pg.position.clone();
        }
        horseV2LocalGroup.visible = true;
    } else {
        if (pg && pg.userData._horseBaseY !== undefined) {
            pg.position.y = pg.userData._horseBaseY;
        }
        horseV2LocalGroup.visible = false;
    }

    if (broadcast) {
        const p = horseV2LocalGroup.position;
        horseV2Broadcast(horseV2Mounted, p, horseV2LocalGroup.rotation.y, false);
    }
}

function horseV2SetupRealtime() {
    if (horseV2Channel || typeof supabaseClient === 'undefined' || !supabaseClient) return;
    horseV2Channel = supabaseClient.channel('yousif-horse-sync-channel-v2', {
        config: { broadcast: { self: false } }
    });

    horseV2Channel.on('broadcast', { event: YOUSIF_HORSE_V2.syncEvent }, ({ payload }) => {
        if (!payload || !payload.username || typeof scene === 'undefined' || !scene) return;
        const uname = String(payload.username).toLowerCase();
        if (currentUser && uname === String(currentUser.username || '').toLowerCase()) return;

        let entry = horseV2RemoteMap.get(uname);
        if (!entry) {
            const built = horseV2CreateMesh(`horse-v2-remote-${uname}`);
            if (!built) return;
            scene.add(built.group);
            entry = {
                group: built.group,
                parts: built.parts,
                targetPos: new THREE.Vector3(payload.x, payload.y, payload.z),
                targetRotY: payload.rotY || 0,
                mounted: Boolean(payload.mounted),
                moving: Boolean(payload.moving),
                phase: 0
            };
            horseV2RemoteMap.set(uname, entry);
        }

        entry.mounted = Boolean(payload.mounted);
        entry.moving = Boolean(payload.moving);
        entry.targetPos.set(payload.x || 0, payload.y || 0, payload.z || 0);
        entry.targetRotY = payload.rotY || 0;
        entry.group.visible = entry.mounted;
    }).subscribe();
}

// ربط زر الحصان الموجود ليعمل بالنسخة المصلحة + المزامنة الجماعية
(function bindHorseV2Button() {
    const btn = document.getElementById('toggle-horse-btn');
    if (!btn) return;
    const fresh = btn.cloneNode(true);
    btn.replaceWith(fresh);
    fresh.addEventListener('click', () => {
        if (!horseV2IsOwner(currentUser)) return;
        horseV2SetMounted(!horseV2Mounted, true);
        showToast(horseV2Mounted ? '🐎 صعدت على حصانك — يظهر الآن للجميع!' : 'نزلت من الحصان.', 'success');
    });
})();

// إيقاف حلقة القسم 24 القديمة لتجنب التضارب واستبدالها بحلقة متزامنة
if (typeof yousifHorseAnimFrame !== 'undefined' && yousifHorseAnimFrame) {
    cancelAnimationFrame(yousifHorseAnimFrame);
    yousifHorseAnimFrame = null;
}

let horseV2LastBroadcastMs = 0;

(function startHorseV2Loop() {
    horseV2SetupRealtime();

    const tick = (nowMs) => {
        requestAnimationFrame(tick);

        const btn = document.getElementById('toggle-horse-btn');
        const isOwner = horseV2IsOwner(currentUser);
        if (btn) {
            btn.classList.toggle('hidden', !isOwner);
            btn.textContent = horseV2Mounted ? '🐎 نزول' : '🐎 الحصان';
        }

        // صعود تلقائي أول مرة بعد جاهزية شخصيتك
        if (isOwner && !horseV2Mounted && !horseV2LocalGroup && horseV2FindPlayerGroup()) {
            horseV2SetMounted(true, true);
        }

        if (horseV2Mounted && horseV2LocalGroup) {
            const pg = horseV2FindPlayerGroup();
            if (pg) {
                if (pg.userData._horseBaseY === undefined) pg.userData._horseBaseY = 0;

                let moved = 0;
                if (horseV2LastPos) {
                    const dx = pg.position.x - horseV2LastPos.x;
                    const dz = pg.position.z - horseV2LastPos.z;
                    const d = Math.hypot(dx, dz);
                    if (d > 0.0008 && d < 4.0) {
                        const boost = (YOUSIF_HORSE_V2.speedBoost - 1) * 0.78;
                        pg.position.x += dx * boost;
                        pg.position.z += dz * boost;
                        moved = Math.hypot(pg.position.x - horseV2LastPos.x, pg.position.z - horseV2LastPos.z);
                    }
                }

                horseV2LocalGroup.position.set(pg.position.x, pg.userData._horseBaseY, pg.position.z);
                horseV2LocalGroup.rotation.y = pg.rotation.y || 0;
                pg.position.y = pg.userData._horseBaseY + YOUSIF_HORSE_V2.seatOffsetY;

                if (!horseV2LastPos) horseV2LastPos = pg.position.clone();
                else horseV2LastPos.copy(pg.position);

                const isMoving = moved > 0.003;
                horseV2Phase += isMoving ? 0.3 : 0.04;
                horseV2Animate(horseV2LocalParts, horseV2Phase, isMoving, nowMs);

                if (nowMs - horseV2LastBroadcastMs > 90) {
                    horseV2LastBroadcastMs = nowMs;
                    horseV2Broadcast(true, horseV2LocalGroup.position, horseV2LocalGroup.rotation.y, isMoving);
                }
            }
        }

        // تحريك أحصنة الموظفين الآخرين (لو كان هناك أكثر من حساب مالك متصل)
        horseV2RemoteMap.forEach(entry => {
            if (!entry.mounted) {
                entry.group.visible = false;
                return;
            }
            entry.group.visible = true;
            entry.group.position.lerp(entry.targetPos, 0.28);
            entry.group.rotation.y = entry.targetRotY;
            entry.phase += entry.moving ? 0.3 : 0.04;
            horseV2Animate(entry.parts, entry.phase, entry.moving, nowMs);
        });
    };

    requestAnimationFrame(tick);
})();

// ==========================================
// 24-C. تثبيت الجلوس الحقيقي فوق السرج أثناء الحركة + مزامنة كاملة عند باقي الموظفين
// ==========================================
const YOUSIF_HORSE_V3 = {
    seatWorldY: 1.52,           // ارتفاع الجلوس الفعلي فوق السرج (ارفعها 0.15 إذا احتجت)
    syncIntervalMs: 120,
    heartbeatMs: 1800,
    badgeName: '🐎 راكب'
};

let horseV3LastSyncMs = 0;
let horseV3LastHeartbeatMs = 0;
const horseV3RemoteState = new Map(); // username -> { mounted, x, y, z, rotY, moving, updatedAt }

function horseV3FindRemotePlayerGroup(username) {
    const target = String(username || '').trim().toLowerCase();
    if (!target || typeof scene === 'undefined' || !scene) return null;

    const maps = [];
    try { if (typeof remoteAvatars !== 'undefined' && remoteAvatars) maps.push(remoteAvatars); } catch (_) {}
    try { if (typeof otherAvatars !== 'undefined' && otherAvatars) maps.push(otherAvatars); } catch (_) {}
    try { if (typeof playerAvatars !== 'undefined' && playerAvatars) maps.push(playerAvatars); } catch (_) {}
    try { if (typeof avatarMeshes !== 'undefined' && avatarMeshes) maps.push(avatarMeshes); } catch (_) {}

    for (const col of maps) {
        if (col instanceof Map) {
            for (const [k, v] of col.entries()) {
                const lbl = `${k} ${v?.username || ''} ${v?.display_name || ''} ${v?.userData?.username || ''}`.toLowerCase();
                if (lbl.includes(target) && v?.group) return v.group;
            }
        } else if (col && typeof col === 'object') {
            for (const [k, v] of Object.entries(col)) {
                const lbl = `${k} ${v?.username || ''} ${v?.display_name || ''} ${v?.userData?.username || ''}`.toLowerCase();
                if (lbl.includes(target) && v?.group) return v.group;
            }
        }
    }

    let found = null;
    scene.traverse(obj => {
        if (found || !obj.isGroup) return;
        if (obj.name === 'manager-giant-statue-root' || String(obj.name || '').startsWith('horse-v2')) return;
        const lbl = `${obj.name || ''} ${obj.userData?.username || ''} ${obj.userData?.display_name || ''}`.toLowerCase();
        if (lbl.includes(target)) found = obj;
    });
    return found;
}

function horseV3SitAvatarOnSaddle(avatarGroup, horsePos, seatY = YOUSIF_HORSE_V3.seatWorldY) {
    if (!avatarGroup || !horsePos) return;
    avatarGroup.position.x = horsePos.x;
    avatarGroup.position.z = horsePos.z;
    avatarGroup.position.y = horsePos.y + seatY;
    avatarGroup.updateMatrixWorld(true);

    // رفع أجزاء الجسم الداخلية إذا كانت الحركة الأصلية تثبّت الـ group على y=0
    const box = new THREE.Box3().setFromObject(avatarGroup);
    const expectedBottom = horsePos.y + seatY;
    if (Number.isFinite(box.min.y) && box.min.y < expectedBottom - 0.12) {
        const lift = expectedBottom - box.min.y;
        avatarGroup.children.forEach(child => {
            if (!child.isSprite) child.position.y += lift;
        });
    }
}

function horseV3BroadcastFull(mounted, pos, rotY, moving, isRequestSync = false) {
    if (!horseV2Channel || !currentUser) return;
    const uname = String(currentUser.username || '').trim().toLowerCase();
    horseV2Channel.send({
        type: 'broadcast',
        event: YOUSIF_HORSE_V2.syncEvent,
        payload: {
            type: isRequestSync ? 'request_sync' : 'state',
            username: uname,
            displayName: currentUser.display_name || currentUser.username,
            mounted: Boolean(mounted),
            x: Number(pos?.x || 0),
            y: Number(pos?.y || 0),
            z: Number(pos?.z || 0),
            rotY: Number(rotY || 0),
            moving: Boolean(moving),
            ts: Date.now()
        }
    }).catch(() => {});
}

// ترقية قناة المزامنة لدعم طلب الحالة الفوري عند دخول موظف جديد
if (typeof supabaseClient !== 'undefined' && supabaseClient) {
    try {
        if (horseV2Channel) supabaseClient.removeChannel(horseV2Channel);
    } catch (_) {}
    horseV2Channel = null;

    horseV2Channel = supabaseClient.channel('yousif-horse-sync-channel-v3', {
        config: { broadcast: { self: false } }
    });

    horseV2Channel
        .on('broadcast', { event: YOUSIF_HORSE_V2.syncEvent }, ({ payload }) => {
            if (!payload || !payload.username) return;
            const uname = String(payload.username).toLowerCase();
            const myUname = String(currentUser?.username || '').toLowerCase();

            // إذا دخل موظف جديد وطلب الحالة، أرسل له حالتك الحالية فوراً
            if (payload.type === 'request_sync') {
                if (horseV2Mounted && horseV2LocalGroup && horseV2IsOwner(currentUser)) {
                    horseV3BroadcastFull(true, horseV2LocalGroup.position, horseV2LocalGroup.rotation.y, false, false);
                }
                return;
            }

            if (myUname && uname === myUname) return;

            horseV3RemoteState.set(uname, {
                mounted: Boolean(payload.mounted),
                x: Number(payload.x || 0),
                y: Number(payload.y || 0),
                z: Number(payload.z || 0),
                rotY: Number(payload.rotY || 0),
                moving: Boolean(payload.moving),
                updatedAt: Date.now()
            });

            if (typeof scene === 'undefined' || !scene) return;
            let entry = horseV2RemoteMap.get(uname);
            if (!entry) {
                const built = horseV2CreateMesh(`horse-v3-remote-${uname}`);
                if (!built) return;
                scene.add(built.group);
                entry = {
                    group: built.group,
                    parts: built.parts,
                    targetPos: new THREE.Vector3(payload.x || 0, payload.y || 0, payload.z || 0),
                    targetRotY: payload.rotY || 0,
                    mounted: Boolean(payload.mounted),
                    moving: Boolean(payload.moving),
                    phase: 0
                };
                horseV2RemoteMap.set(uname, entry);
            }
            entry.mounted = Boolean(payload.mounted);
            entry.moving = Boolean(payload.moving);
            entry.targetPos.set(payload.x || 0, payload.y || 0, payload.z || 0);
            entry.targetRotY = payload.rotY || 0;
            entry.group.visible = entry.mounted;
        })
        .subscribe((status) => {
            if (status === 'SUBSCRIBED') {
                horseV3BroadcastFull(false, { x: 0, y: 0, z: 0 }, 0, false, true);
            }
        });
}

// تجاوز دالة الصعود/النزول لتبث الحالة الكاملة فوراً
const _prevHorseSetMountedV3 = horseV2SetMounted;
horseV2SetMounted = function(state, broadcast = true) {
    _prevHorseSetMountedV3(state, false);
    if (broadcast && horseV2LocalGroup) {
        horseV3BroadcastFull(horseV2Mounted, horseV2LocalGroup.position, horseV2LocalGroup.rotation.y, false, false);
    }
};

// حلقة تثبيت الجلوس بعد حركة المشهد (تعمل متأخرة قليلاً في الفريم لتفادي تصفير الارتفاع)
(function startHorseV3SeatLockLoop() {
    const lockTick = (nowMs) => {
        requestAnimationFrame(lockTick);

        if (horseV2Mounted && horseV2LocalGroup) {
            const pg = horseV2FindPlayerGroup();
            if (pg) {
                horseV3SitAvatarOnSaddle(pg, horseV2LocalGroup.position, YOUSIF_HORSE_V3.seatWorldY);
            }

            if (nowMs - horseV3LastSyncMs > YOUSIF_HORSE_V3.syncIntervalMs || nowMs - horseV3LastHeartbeatMs > YOUSIF_HORSE_V3.heartbeatMs) {
                horseV3LastSyncMs = nowMs;
                horseV3LastHeartbeatMs = nowMs;
                horseV3BroadcastFull(true, horseV2LocalGroup.position, horseV2LocalGroup.rotation.y, true, false);
            }
        }

        horseV3RemoteState.forEach((st, uname) => {
            const entry = horseV2RemoteMap.get(uname);
            if (!entry) return;
            if (!st.mounted || Date.now() - st.updatedAt > 15000) {
                entry.group.visible = false;
                return;
            }
            entry.group.visible = true;
            const remotePlayer = horseV3FindRemotePlayerGroup(uname);
            if (remotePlayer) {
                horseV3SitAvatarOnSaddle(remotePlayer, entry.group.position, YOUSIF_HORSE_V3.seatWorldY);
            }
        });
    };

    requestAnimationFrame(lockTick);
})();

// ==========================================
// 24-D. وضعية جلوس حقيقية طبيعية فوق السرج (أرجل مثنية للأمام + جذع مائل + أذرع ممسكة)
//       + حفظ واستعادة الوضعية الطبيعية عند النزول
// ==========================================
const YOUSIF_HORSE_V4 = {
    seatLiftY: 0.72,          // ضبط ارتفاع المقعد فوق السرج (عدّله قليلاً إذا احتجت)
    torsoLeanX: 0.14,         // ميلان خفيف للأمام مع حركة الحصان
    legPitchX: -1.18,         // ثني الأرجل للأمام حول جانبي الحصان
    legSpreadZ: 0.14,         // فتح بسيط للرجلين حول السرج
    armPitchX: -0.62,         // مدّ الذراعين للأمام نحو الرقبة/اللجام
    labelLiftY: -0.42         // إنزال لافتة الاسم قليلاً لتبقى قريبة من الرأس أثناء الجلوس
};

const horseV4PoseBackup = new WeakMap();

function horseV4CollectLimbs(avatarGroup) {
    const legs = [];
    const arms = [];
    let torso = null;
    const sprites = [];

    if (!avatarGroup) return { legs, arms, torso, sprites };

    avatarGroup.traverse(obj => {
        if (obj.isSprite) {
            sprites.push(obj);
            return;
        }
        const n = String(obj.name || '').toLowerCase();
        const y = obj.position ? obj.position.y : 0;

        if (n.includes('leg') || n.includes('foot') || n.includes('thigh') || n.includes('calf')) {
            legs.push(obj);
        } else if (n.includes('arm') || n.includes('hand') || n.includes('shoulder')) {
            arms.push(obj);
        } else if (!torso && (n.includes('torso') || n.includes('body') || n.includes('chest'))) {
            torso = obj;
        }
    });

    // احتياط للشخصيات المبنية من صناديق بدون أسماء مفاصل صريحة
    if (!legs.length || !arms.length) {
        avatarGroup.children.forEach(ch => {
            if (!ch || ch.isSprite) return;
            const x = Math.abs(ch.position?.x || 0);
            const y = ch.position?.y || 0;
            if (y < 0.72 && x > 0.04 && !legs.includes(ch)) legs.push(ch);
            else if (y >= 0.72 && y <= 1.38 && x >= 0.24 && !arms.includes(ch)) arms.push(ch);
            else if (!torso && y >= 0.72 && y <= 1.35 && x < 0.24) torso = ch;
        });
    }

    return { legs, arms, torso, sprites };
}

function horseV4BackupPose(avatarGroup) {
    if (!avatarGroup || horseV4PoseBackup.has(avatarGroup)) return;
    const { legs, arms, torso, sprites } = horseV4CollectLimbs(avatarGroup);
    const snap = {
        groupY: avatarGroup.position.y,
        childrenY: avatarGroup.children.map(c => ({ obj: c, y: c.position.y, rx: c.rotation.x, ry: c.rotation.y, rz: c.rotation.z })),
        legs: legs.map(o => ({ obj: o, x: o.position.x, y: o.position.y, rx: o.rotation.x, rz: o.rotation.z })),
        arms: arms.map(o => ({ obj: o, x: o.position.x, y: o.position.y, rx: o.rotation.x, rz: o.rotation.z })),
        torso: torso ? { obj: torso, rx: torso.rotation.x, y: torso.position.y } : null,
        sprites: sprites.map(s => ({ obj: s, y: s.position.y }))
    };
    horseV4PoseBackup.set(avatarGroup, snap);
}

function horseV4RestorePose(avatarGroup) {
    if (!avatarGroup) return;
    const snap = horseV4PoseBackup.get(avatarGroup);
    if (!snap) return;

    snap.childrenY.forEach(item => {
        if (!item.obj) return;
        item.obj.position.y = item.y;
        item.obj.rotation.x = item.rx;
        item.obj.rotation.y = item.ry;
        item.obj.rotation.z = item.rz;
    });
    snap.legs.forEach(item => {
        if (!item.obj) return;
        item.obj.position.x = item.x;
        item.obj.position.y = item.y;
        item.obj.rotation.x = item.rx;
        item.obj.rotation.z = item.rz;
    });
    snap.arms.forEach(item => {
        if (!item.obj) return;
        item.obj.position.x = item.x;
        item.obj.position.y = item.y;
        item.obj.rotation.x = item.rx;
        item.obj.rotation.z = item.rz;
    });
    if (snap.torso?.obj) {
        snap.torso.obj.rotation.x = snap.torso.rx;
        snap.torso.obj.position.y = snap.torso.y;
    }
    snap.sprites.forEach(item => {
        if (item.obj) item.obj.position.y = item.y;
    });
    avatarGroup.position.y = snap.groupY || 0;
    horseV4PoseBackup.delete(avatarGroup);
}

function horseV4ApplySittingPose(avatarGroup, horsePos, moving = false, nowMs = 0) {
    if (!avatarGroup || !horsePos) return;
    horseV4BackupPose(avatarGroup);

    const bounce = moving ? Math.abs(Math.sin(nowMs * 0.012)) * 0.06 : Math.sin(nowMs * 0.0025) * 0.015;
    avatarGroup.position.x = horsePos.x;
    avatarGroup.position.z = horsePos.z;
    avatarGroup.position.y = horsePos.y + YOUSIF_HORSE_V4.seatLiftY + bounce;

    const { legs, arms, torso, sprites } = horseV4CollectLimbs(avatarGroup);

    if (torso) {
        torso.rotation.x = YOUSIF_HORSE_V4.torsoLeanX + (moving ? Math.sin(nowMs * 0.012) * 0.05 : 0);
    }

    legs.forEach(leg => {
        const sideSign = leg.position.x >= 0 ? 1 : -1;
        leg.rotation.x = YOUSIF_HORSE_V4.legPitchX;
        leg.rotation.z = sideSign * YOUSIF_HORSE_V4.legSpreadZ;
        leg.position.y = Math.min(leg.position.y, 0.56);
    });

    arms.forEach(arm => {
        const sideSign = arm.position.x >= 0 ? 1 : -1;
        arm.rotation.x = YOUSIF_HORSE_V4.armPitchX + (moving ? Math.sin(nowMs * 0.012) * 0.06 : 0);
        arm.rotation.z = -sideSign * 0.14;
    });

    sprites.forEach(sp => {
        if (sp.userData._baseSpriteY === undefined) sp.userData._baseSpriteY = sp.position.y;
        sp.position.y = sp.userData._baseSpriteY + YOUSIF_HORSE_V4.labelLiftY;
    });
}

// استبدال دالة الجلوس السابقة بوضعية الجلوس الحقيقية
if (typeof horseV3SitAvatarOnSaddle === 'function') {
    horseV3SitAvatarOnSaddle = function(avatarGroup, horsePos) {
        horseV4ApplySittingPose(avatarGroup, horsePos, true, performance.now());
    };
}

// استعادة الوقوف الطبيعي عند النزول من الحصان
const _prevHorseSetMountedV4 = typeof horseV2SetMounted === 'function' ? horseV2SetMounted : null;
if (_prevHorseSetMountedV4) {
    horseV2SetMounted = function(state, broadcast = true) {
        const wasMounted = horseV2Mounted;
        _prevHorseSetMountedV4(state, broadcast);
        if (wasMounted && !state) {
            const pg = typeof horseV2FindPlayerGroup === 'function' ? horseV2FindPlayerGroup() : null;
            horseV4RestorePose(pg);
        }
    };
}

// حلقة نهائية تضمن بقاء وضعية الجلوس متزامنة للمالك ولباقي الموظفين بعد كل فريم
(function startHorseV4Loop() {
    const tick = (nowMs) => {
        requestAnimationFrame(tick);

        if (typeof horseV2Mounted !== 'undefined' && horseV2Mounted && horseV2LocalGroup) {
            const pg = typeof horseV2FindPlayerGroup === 'function' ? horseV2FindPlayerGroup() : null;
            if (pg) {
                horseV4ApplySittingPose(pg, horseV2LocalGroup.position, true, nowMs);
            }
        }

        if (typeof horseV3RemoteState !== 'undefined' && typeof horseV2RemoteMap !== 'undefined') {
            horseV3RemoteState.forEach((st, uname) => {
                const entry = horseV2RemoteMap.get(uname);
                if (!entry || !st.mounted || Date.now() - st.updatedAt > 15000) return;
                const remotePlayer = typeof horseV3FindRemotePlayerGroup === 'function'
                    ? horseV3FindRemotePlayerGroup(uname)
                    : null;
                if (remotePlayer) {
                    horseV4ApplySittingPose(remotePlayer, entry.group.position, Boolean(st.moving), nowMs);
                }
            });
        }
    };

    requestAnimationFrame(tick);
})();

// ==========================================
// 26. مزامنة الحصان عبر جدول rider_horse_state في قاعدة البيانات (مرئي للجميع)
// ==========================================
let horseDbLastWriteMs = 0;
let horseDbPollTimer = null;

function horseDbUpsertRemote(row) {
    if (!row || !row.username || typeof scene === 'undefined' || !scene) return;
    const uname = String(row.username).trim().toLowerCase();
    const myUname = String(currentUser?.username || '').trim().toLowerCase();
    if (myUname && uname === myUname) return;

    if (typeof horseV2RemoteMap === 'undefined' || typeof horseV2CreateMesh !== 'function') return;

    let entry = horseV2RemoteMap.get(uname);
    if (!entry) {
        const built = horseV2CreateMesh(`horse-db-${uname}`);
        if (!built) return;
        scene.add(built.group);
        entry = {
            group: built.group,
            parts: built.parts,
            targetPos: new THREE.Vector3(Number(row.pos_x || 0), Number(row.pos_y || 0), Number(row.pos_z || 0)),
            targetRotY: Number(row.rot_y || 0),
            mounted: Boolean(row.mounted),
            moving: Boolean(row.moving),
            phase: 0
        };
        horseV2RemoteMap.set(uname, entry);
    }

    entry.mounted = Boolean(row.mounted);
    entry.moving = Boolean(row.moving);
    entry.targetPos.set(Number(row.pos_x || 0), Number(row.pos_y || 0), Number(row.pos_z || 0));
    entry.targetRotY = Number(row.rot_y || 0);
    entry.group.visible = entry.mounted;

    if (typeof horseV3RemoteState !== 'undefined') {
        horseV3RemoteState.set(uname, {
            mounted: Boolean(row.mounted),
            x: Number(row.pos_x || 0),
            y: Number(row.pos_y || 0),
            z: Number(row.pos_z || 0),
            rotY: Number(row.rot_y || 0),
            moving: Boolean(row.moving),
            updatedAt: Date.now()
        });
    }
}

async function horseDbFetchAll() {
    if (typeof supabaseClient === 'undefined' || !supabaseClient) return;
    try {
        const { data, error } = await supabaseClient
            .from('rider_horse_state')
            .select('*');
        if (error || !Array.isArray(data)) return;
        data.forEach(horseDbUpsertRemote);
    } catch (_) {}
}

async function horseDbPushState(mounted, pos, rotY, moving, force = false) {
    if (typeof supabaseClient === 'undefined' || !supabaseClient || !currentUser) return;
    if (typeof horseV2IsOwner === 'function' && !horseV2IsOwner(currentUser)) return;

    const now = performance.now();
    if (!force && now - horseDbLastWriteMs < 350) return;
    horseDbLastWriteMs = now;

    const uname = String(currentUser.username || '').trim().toLowerCase();
    const dname = currentUser.display_name || currentUser.username || uname;

    try {
        await supabaseClient.rpc('set_rider_horse_state', {
            p_username: uname,
            p_display_name: dname,
            p_mounted: Boolean(mounted),
            p_x: Number(pos?.x || 0),
            p_y: Number(pos?.y || 0),
            p_z: Number(pos?.z || 0),
            p_rot_y: Number(rotY || 0),
            p_moving: Boolean(moving)
        });
    } catch (_) {}
}

// ربط البث مع قاعدة البيانات عند الصعود/النزول والحركة
if (typeof horseV3BroadcastFull === 'function') {
    const _prevBroadcastV3 = horseV3BroadcastFull;
    horseV3BroadcastFull = function(mounted, pos, rotY, moving, isRequestSync = false) {
        _prevBroadcastV3(mounted, pos, rotY, moving, isRequestSync);
        if (!isRequestSync) {
            horseDbPushState(mounted, pos, rotY, moving, !mounted);
        }
    };
}

// الاشتراك في تغييرات جدول rider_horse_state + مزامنة دورية خفيفة للجميع
(function bootHorseDbSync() {
    if (typeof supabaseClient === 'undefined' || !supabaseClient) return;

    supabaseClient
        .channel('rider-horse-db-live-v1')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'rider_horse_state' }, (payload) => {
            if (payload.eventType === 'DELETE' && payload.old?.username) {
                const u = String(payload.old.username).toLowerCase();
                const entry = typeof horseV2RemoteMap !== 'undefined' ? horseV2RemoteMap.get(u) : null;
                if (entry?.group) entry.group.visible = false;
                return;
            }
            if (payload.new) horseDbUpsertRemote(payload.new);
        })
        .subscribe();

    horseDbFetchAll();
    if (horseDbPollTimer) clearInterval(horseDbPollTimer);
    horseDbPollTimer = setInterval(horseDbFetchAll, 2000);
})();


buildEnvironment();
buildRacks();
fetchAllData();
loadFailedQueueFromDB();
setupRealtime();
initAuthSystem();
animate();
