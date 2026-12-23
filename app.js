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
            .limit(300);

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

// --- سجل الحركات الشامل (مفصّل بالكامل) ---
const auditModal = document.getElementById('audit-modal');
const auditList = document.getElementById('audit-list');
const auditSearchInput = document.getElementById('audit-search-input');
const auditActionFilter = document.getElementById('audit-action-filter');

function renderAuditList() {
    const q = auditSearchInput.value.trim().toLowerCase();
    const act = auditActionFilter.value;

    const filtered = auditLogs.filter(l => {
        const matchAct = !act || l.action_type === act;
        const matchQ = !q ||
            (l.tracking_number && l.tracking_number.toLowerCase().includes(q)) ||
            (l.pkg_code && l.pkg_code.toLowerCase().includes(q)) ||
            (l.client_name && l.client_name.toLowerCase().includes(q)) ||
            (l.client_code && l.client_code.toLowerCase().includes(q)) ||
            (l.from_shelf && l.from_shelf.toLowerCase().includes(q)) ||
            (l.to_shelf && l.to_shelf.toLowerCase().includes(q)) ||
            (l.details && l.details.toLowerCase().includes(q));
        return matchAct && matchQ;
    });

    // تحديث شريط الإحصائيات
    document.getElementById('audit-stat-total').textContent = filtered.length;
    document.getElementById('audit-stat-in').textContent = filtered.filter(l => l.action_type === 'إدخال').length;
    document.getElementById('audit-stat-del').textContent = filtered.filter(l => l.action_type === 'تسليم').length;
    document.getElementById('audit-stat-mod').textContent = filtered.filter(l => l.action_type === 'نقل' || l.action_type === 'تعديل').length;

    auditList.innerHTML = filtered.length ? '' : '<div class="empty-msg">لا توجد حركات مطابقة</div>';
    filtered.forEach(log => {
        const el = document.createElement('div');
        el.className = 'audit-item';
        el.innerHTML = `
            <div class="audit-info">
                <div>
                    <span class="audit-tag tag-${log.action_type}">${log.action_type}</span>
                    <strong>${log.pkg_code || log.tracking_number || '-'}</strong>
                    ${log.client_name ? ` — <span style="color:#1e40af;font-weight:600">${log.client_name}</span>` : ''}
                    ${log.client_code ? ` <small style="color:#64748b">(${log.client_code})</small>` : ''}
                </div>
                <div class="audit-meta-chips">
                    ${log.tracking_number && log.tracking_number !== log.pkg_code ? `<span class="spec-chip">تتبع: ${log.tracking_number}</span>` : ''}
                    ${log.from_shelf ? `<span class="spec-chip">من طابق: ${log.from_shelf}</span>` : ''}
                    ${log.to_shelf ? `<span class="spec-chip">إلى طابق: ${log.to_shelf}</span>` : ''}
                </div>
                <div class="shipment-meta">${log.details || '-'}</div>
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
document.getElementById('close-audit-modal').addEventListener('click', () => auditModal.classList.add('hidden'));

// --- أرشيف المُسلّمة (مفصّل بالكامل) ---
const archiveModal = document.getElementById('archive-modal');
const archiveList = document.getElementById('archive-list');
const archiveSearchInput = document.getElementById('archive-search-input');

function renderArchiveList() {
    const q = archiveSearchInput.value.trim().toLowerCase();
    const filtered = archive.filter(a =>
        !q ||
        (a.tracking_number && a.tracking_number.toLowerCase().includes(q)) ||
        (a.pkg_code && a.pkg_code.toLowerCase().includes(q)) ||
        (a.client_name && a.client_name.toLowerCase().includes(q)) ||
        (a.client_code && a.client_code.toLowerCase().includes(q)) ||
        (a.shelf_id && a.shelf_id.toLowerCase().includes(q))
    );

    const totals = calculateUniqueTotals(filtered);
    document.getElementById('arch-stat-count').textContent = filtered.length;
    document.getElementById('arch-stat-weight').textContent = `${totals.totalWeight.toFixed(2)} kg`;
    document.getElementById('arch-stat-cbm').textContent = `${totals.totalCbm.toFixed(4)} CBM`;

    archiveList.innerHTML = filtered.length ? '' : '<div class="empty-msg">الأرشيف فارغ</div>';
    filtered.forEach(item => {
        const card = document.createElement('div');
        card.className = 'shipment-card';
        card.innerHTML = `
            <div class="shipment-top-row">
                <div class="shipment-code">${item.pkg_code || item.tracking_number}</div>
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
    const overheadFactor = 2.6; // معامل تقديري لفهارس PostgreSQL وبيانات النظام

    const activeBytes = encoder.encode(JSON.stringify(shipments)).length * overheadFactor;
    const archiveBytes = encoder.encode(JSON.stringify(archive)).length * overheadFactor;
    const auditBytes = encoder.encode(JSON.stringify(auditLogs)).length * overheadFactor;
    const totalDbBytes = activeBytes + archiveBytes + auditBytes;

    const limitBytes = 500 * 1024 * 1024; // 500 MB للخطة المجانية في Supabase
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

    // حساب حجم صور الشحنات الفاشلة في IndexedDB و LocalStorage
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
    await exportProfessionalExcel({
        filename: `سجل_الحركات_${new Date().toISOString().slice(0, 10)}.xlsx`,
        sheetName: 'سجل الحركات',
        title: 'سجل الحركات الشامل (Audit Log) — الوسام إكسبريس',
        subtitle: `تاريخ التصدير: ${formatDate(new Date().toISOString())} | إجمالي الحركات المسجّلة: ${auditLogs.length}`,
        columns: [
            { header: 'نوع الحركة', key: 'act', width: 13 },
            { header: 'رقم التتبع', key: 'tracking', width: 26 },
            { header: 'رمز الطرد', key: 'pkg', width: 28 },
            { header: 'كود العميل', key: 'ccode', width: 14 },
            { header: 'اسم العميل', key: 'cname', width: 22 },
            { header: 'من طابق', key: 'from', width: 12 },
            { header: 'إلى طابق', key: 'to', width: 12 },
            { header: 'التفاصيل الكاملة', key: 'details', width: 38 },
            { header: 'التاريخ والوقت', key: 'date', width: 20 }
        ],
        rows: auditLogs.map(l => ({
            act: l.action_type, tracking: l.tracking_number || '-', pkg: l.pkg_code || '-',
            ccode: l.client_code || '-', cname: l.client_name || '-', from: l.from_shelf || '-',
            to: l.to_shelf || '-', details: l.details || '-', date: formatDate(l.created_at)
        }))
    });
    showToast('تم تصدير سجل الحركات الاحترافي بنجاح', 'success');
});

document.getElementById('export-archive-btn').addEventListener('click', async () => {
    const totals = calculateUniqueTotals(archive);
    await exportProfessionalExcel({
        filename: `أرشيف_المسلمة_${new Date().toISOString().slice(0, 10)}.xlsx`,
        sheetName: 'أرشيف المُسلّمة',
        title: 'تقرير الشحنات المُسلّمة (الأرشيف) — الوسام إكسبريس',
        subtitle: `تاريخ التصدير: ${formatDate(new Date().toISOString())} | إجمالي الطرود المُسلّمة: ${archive.length} | الوزن: ${totals.totalWeight.toFixed(2)} kg | الحجم: ${totals.totalCbm.toFixed(4)} CBM`,
        columns: [
            { header: 'الطابق السابق', key: 'shelf', width: 13 },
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
        rows: archive.map(a => ({
            shelf: a.shelf_id || '-', tracking: a.tracking_number, pkg: a.pkg_code,
            ccode: a.client_code || '-', cname: a.client_name || '-', weight: Number(a.weight_kg || 0),
            cbm: Number(a.cbm || 0), seq: a.pkg_sequence || '1/1', pack: a.packaging_type || 'كيس',
            ship: a.shipping_type || '-', inDate: formatDate(a.created_at),
            outDate: formatDate(a.delivered_at), stay: calcDaysInWarehouse(a.created_at, a.delivered_at),
            notes: a.notes || ''
        })),
        summaryRow: {
            shelf: 'الإجمالي', tracking: `${archive.length} طرد مُسلّم`, pkg: `${totals.uniqueCount} شحنة فريدة`,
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

    // تحريك شخصيات الموظفين (المشي + تأرجح اليدين والقدمين)
    const walkSpeed = 3.2;
    activeAvatars.forEach(av => {
        if (av.path.length > 0) {
            const target = av.path[0];
            const dir = target.clone().sub(av.group.position);
            dir.y = 0;
            const dist = dir.length();

            if (dist < 0.12) {
                av.group.position.x = target.x;
                av.group.position.z = target.z;
                av.path.shift();
            } else {
                dir.normalize();
                av.group.position.addScaledVector(dir, walkSpeed * dt);
                const targetAngle = Math.atan2(dir.x, dir.z);
                av.group.rotation.y = targetAngle;

                // حركة المشي للأطراف
                const swing = Math.sin(t * 11) * 0.65;
                av.limbs.leftLegPivot.rotation.x = swing;
                av.limbs.rightLegPivot.rotation.x = -swing;
                av.limbs.leftArmPivot.rotation.x = -swing * 0.8;
                av.limbs.rightArmPivot.rotation.x = swing * 0.8;
            }
        } else {
            // العودة لوضع الوقوف بهدوء
            av.limbs.leftLegPivot.rotation.x *= 0.85;
            av.limbs.rightLegPivot.rotation.x *= 0.85;
            av.limbs.leftArmPivot.rotation.x *= 0.85;
            av.limbs.rightArmPivot.rotation.x *= 0.85;
        }
    });

    // فتح وإغلاق الأبواب تلقائياً عند اقتراب أو ابتعاد أي شخصية
    warehouseDoors.forEach(door => {
        let someoneNear = false;
        activeAvatars.forEach(av => {
            const d = Math.hypot(av.group.position.x - door.worldPos.x, av.group.position.z - door.worldPos.z);
            if (d < 1.85) someoneNear = true;
        });
        const targetAngle = someoneNear ? Math.PI * 0.52 : 0;
        door.currentAngle += (targetAngle - door.currentAngle) * 0.12;
        door.pivot.rotation.y = door.currentAngle;
    });

    controls.update();
    renderer.render(scene, camera);
}

buildEnvironment();
buildRacks();
fetchAllData();
loadFailedQueueFromDB();
setupRealtime();
initAuthSystem();
animate();
