/* طلقة Talqa — shared state (localStorage)
   All 3 apps read/write the same key when served from the same origin
   (e.g. python3 -m http.server). Opening via file:// usually also
   shares localStorage per directory in most browsers, but a local
   server is the reliable way. */
const TALQA_KEY = "talqa_state_v1";

const CATEGORIES = [
  { id: "restaurants", name: "مطاعم", icon: "م", color: "#e8590c" },
  { id: "markets", name: "أسواق وخضار وفاكهة", icon: "س", color: "#2b8a3e" },
  { id: "meat", name: "محلات لحوم", icon: "ل", color: "#c92a2a" },
  { id: "fish", name: "محلات أسماك", icon: "أ", color: "#1971c2" },
  { id: "sweets", name: "حلويات", icon: "ح", color: "#a61e4d" },
  { id: "pharmacies", name: "صيدليات", icon: "ص", color: "#0b7285" },
  { id: "homemade", name: "أكلات منزلية", icon: "ب", color: "#e67700" },
];
const CUISINES = ["الكل", "مصري", "يمني", "سوري", "صيني", "مغربي", "سوداني"];
const STATUS = {
  new: "جديد — بانتظار قبول المطعم",
  accepted: "المطعم قبل الطلب",
  preparing: "قيد التحضير",
  ready: "جاهز — بانتظار مندوب",
  assigned: "المندوب قبل التوصيل",
  picked: "المندوب استلم وفي الطريق",
  delivered: "تم التوصيل",
  rejected: "مرفوض من المطعم",
};

function seedState() {
  return {
    items: [],
    orders: [],
    seq: 1000,
  };
}
function loadState() {
  try {
    const raw = localStorage.getItem(TALQA_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) { /* fall through to seed */ }
  const s = seedState();
  saveState(s);
  return s;
}
function saveState(s) { localStorage.setItem(TALQA_KEY, JSON.stringify(s)); }
function money(n) { return Number(n).toLocaleString("ar-EG") + " ج.م"; }
function catName(id) { const c = CATEGORIES.find(c => c.id === id); return c ? c.name : id; }
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function resetDemo() {
  if (confirm("تصفير بيانات التجربة والرجوع للبيانات الافتراضية؟")) {
    localStorage.removeItem(TALQA_KEY);
    location.reload();
  }
}
