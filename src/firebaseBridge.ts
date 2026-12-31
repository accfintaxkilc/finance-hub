import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type QueryConstraint,
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export interface UserProfileRecord {
  uid: string;
  email: string;
  namaLengkap: string;
  nik: string;
  divisi: 'Keuangan' | 'BOT' | 'Komersil' | 'Cabang';
  subDivisi: string;
  roleFinal: 'Administrator' | 'Manajemen' | 'Kepala Cabang' | 'Staf Cabang';
  cabang: string;
  statusAkun: 'Aktif' | 'Menunggu' | 'Nonaktif';
  defaultBankName?: string;
  defaultBankAccount?: string;
  defaultBankHolder?: string;
  digitalSignature?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SigEntry {
  name: string;
  nik: string;
  divisi: string;
  subDivisi: string;
  timestamp: string;
  auto: boolean;
  signature?: string;
}

const BOOTSTRAPPED_ADMIN_EMAIL = 'lcfinanceparekediri@gmail.com';
const VALID_POS = ['Operasional', 'Member', 'Inventaris', 'Marketing'] as const;
const VALID_STATUS = ['Pending', 'Submit', 'Approved', 'Revision'] as const;
const VALID_DIVISI = ['Keuangan', 'BOT', 'Komersil', 'Cabang'] as const;
const VALID_ROLES = ['Administrator', 'Manajemen', 'Kepala Cabang', 'Staf Cabang'] as const;
const VALID_AKUN_STATUS = ['Aktif', 'Menunggu', 'Nonaktif'] as const;

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionStatus: 'checking' | 'connected' | 'offline' = 'checking';
let connectionDetail = 'Menghubungkan ke Firebase Firestore...';

async function testConnection(): Promise<{ status: 'checking' | 'connected' | 'offline'; detail: string }> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    connectionStatus = 'connected';
    connectionDetail = `Terhubung ke ${firebaseConfig.projectId}`;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('the client is offline') || msg.includes('Failed to get document because the client is offline')) {
      connectionStatus = 'offline';
      connectionDetail = 'Koneksi ke Firebase Firestore sedang offline.';
      console.error('Please check your Firebase configuration.');
    } else {
      // Server merespons (mis. permission-denied sebelum login karena default-deny rules) -> Firestore aktif & online
      connectionStatus = 'connected';
      connectionDetail = `Terhubung ke ${firebaseConfig.projectId}`;
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('kilc-cloud-connection', { detail: { status: connectionStatus, detail: connectionDetail } }));
  }
  return { status: connectionStatus, detail: connectionDetail };
}

if (typeof window !== 'undefined') {
  void testConnection();
}

function sanitizeId(raw: string, fallbackPrefix = 'doc'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  if (cleaned) return cleaned;
  return `${fallbackPrefix}_${Date.now()}`;
}

function clip(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function safePos(val: unknown): (typeof VALID_POS)[number] {
  const s = String(val || '').trim();
  if (s === 'Investasi') return 'Inventaris';
  if ((VALID_POS as readonly string[]).includes(s)) return s as (typeof VALID_POS)[number];
  return 'Operasional';
}

function safeStatus(val: unknown): (typeof VALID_STATUS)[number] {
  const s = String(val || '').trim();
  if ((VALID_STATUS as readonly string[]).includes(s)) return s as (typeof VALID_STATUS)[number];
  return 'Pending';
}

function safeNum(val: unknown, min = 0, max = 100000000000): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function safeInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = Math.trunc(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function safePeriod(tahun: number, bulan: number): string {
  const m1 = bulan >= 0 && bulan <= 11 ? bulan + 1 : Math.max(1, Math.min(12, bulan));
  return `${tahun}-${String(m1).padStart(2, '0')}`;
}

const SIGNATURE_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_SIGNATURE_LEN = 24000;

function cleanSignatureDataUrl(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length > MAX_SIGNATURE_LEN) return '';
  return SIGNATURE_DATA_URL_RE.test(s) ? s : '';
}

function cleanSigEntry(raw: unknown): SigEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const name = clip(obj.name, 120);
  const nik = clip(obj.nik, 40);
  const divisi = clip(obj.divisi, 60);
  const timestamp = clip(obj.timestamp, 60);
  if (!name || !nik || !divisi || !timestamp) return null;
  const signature = cleanSignatureDataUrl(obj.signature);
  const entry: SigEntry = {
    name,
    nik,
    divisi,
    subDivisi: clip(obj.subDivisi, 60),
    timestamp,
    auto: Boolean(obj.auto),
  };
  if (signature) entry.signature = signature;
  return entry;
}

let activeUnsubs: Unsubscribe[] = [];
let currentProfile: UserProfileRecord | null = null;
let authReady = false;
let currentAuthUser: FirebaseUser | null = null;

function stopRealtimeSync(): void {
  activeUnsubs.forEach((unsub) => {
    try {
      unsub();
    } catch {
      // ignore
    }
  });
  activeUnsubs = [];
}

function isBootstrappedAdminEmail(email?: string | null): boolean {
  return String(email || '').trim().toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL;
}

const PENDING_REG_META_KEY = 'kilc_pending_reg_meta_v1';

interface RegistrationMeta {
  namaLengkap?: string;
  nik?: string;
  divisi?: string;
  subDivisi?: string;
  cabang?: string;
}

function savePendingRegMeta(uid: string, meta: RegistrationMeta): void {
  try {
    const raw = localStorage.getItem(PENDING_REG_META_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, RegistrationMeta>) : {};
    map[uid] = meta;
    localStorage.setItem(PENDING_REG_META_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

function consumePendingRegMeta(uid: string): RegistrationMeta | null {
  try {
    const raw = localStorage.getItem(PENDING_REG_META_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, RegistrationMeta>;
    const meta = map[uid] || null;
    if (meta) {
      delete map[uid];
      localStorage.setItem(PENDING_REG_META_KEY, JSON.stringify(map));
    }
    return meta;
  } catch {
    return null;
  }
}

function translateFirebaseAuthError(error: unknown): string {
  const code = (error as { code?: string })?.code || '';
  if (code === 'auth/operation-not-allowed') {
    return 'Login Email/Password belum diaktifkan di Firebase Console (Authentication → Sign-in method → Email/Password).';
  }
  if (code === 'auth/email-already-in-use') {
    return 'Email ini sudah terdaftar di Firebase. Silakan masuk di tab MASUK.';
  }
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return 'Email atau kata sandi tidak sesuai.';
  }
  if (code === 'auth/invalid-email') {
    return 'Format alamat email tidak valid.';
  }
  if (code === 'auth/weak-password') {
    return 'Kata sandi minimal 6 karakter.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Terlalu banyak percobaan. Silakan tunggu beberapa saat lalu coba lagi.';
  }
  if (code === 'auth/popup-closed-by-user') {
    return 'Jendela login Google ditutup sebelum selesai.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'Domain aplikasi belum didaftarkan di Firebase Console → Authentication → Settings → Authorized domains.';
  }
  return error instanceof Error ? error.message : 'Gagal memproses autentikasi Firebase.';
}

async function ensureUserProfile(
  fbUser: FirebaseUser,
  preferredCabang = 'Bogor',
  regMeta?: RegistrationMeta | null,
): Promise<UserProfileRecord> {
  const path = `userProfiles/${fbUser.uid}`;
  const isAdminEmail = isBootstrappedAdminEmail(fbUser.email);
  try {
    const snap = await getDoc(doc(db, 'userProfiles', fbUser.uid));
    if (snap.exists()) {
      const data = snap.data() as UserProfileRecord;
      if (isAdminEmail && (data.roleFinal !== 'Administrator' || data.statusAkun !== 'Aktif' || data.divisi !== 'Keuangan' || data.cabang !== 'Semua Cabang')) {
        await updateDoc(doc(db, 'userProfiles', fbUser.uid), {
          divisi: 'Keuangan',
          roleFinal: 'Administrator',
          cabang: 'Semua Cabang',
          statusAkun: 'Aktif',
          updatedAt: serverTimestamp(),
        });
        const upgraded: UserProfileRecord = {
          ...data,
          divisi: 'Keuangan',
          roleFinal: 'Administrator',
          cabang: 'Semua Cabang',
          statusAkun: 'Aktif',
        };
        currentProfile = upgraded;
        return upgraded;
      }
      currentProfile = data;
      return data;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }

  const savedMeta = regMeta || consumePendingRegMeta(fbUser.uid);
  const defaultName = clip(savedMeta?.namaLengkap || fbUser.displayName || fbUser.email?.split('@')[0] || 'Pengguna KILC', 120);
  const nikAuto = clip(
    savedMeta?.nik || sanitizeId((fbUser.email?.split('@')[0] || fbUser.uid).toUpperCase(), 'USR').slice(0, 20),
    40,
  );
  const rawDiv = String(savedMeta?.divisi || 'Cabang');
  const validDiv = (VALID_DIVISI as readonly string[]).includes(rawDiv)
    ? (rawDiv as (typeof VALID_DIVISI)[number])
    : 'Cabang';

  const profile: UserProfileRecord = {
    uid: fbUser.uid,
    email: clip(fbUser.email, 160),
    namaLengkap: isAdminEmail ? clip(fbUser.displayName || 'Administrator KILC', 120) : defaultName,
    nik: isAdminEmail ? 'ADMIN-KILC' : nikAuto,
    divisi: isAdminEmail ? 'Keuangan' : validDiv,
    subDivisi: isAdminEmail ? '' : clip(savedMeta?.subDivisi || '', 60),
    roleFinal: isAdminEmail ? 'Administrator' : 'Staf Cabang',
    cabang: isAdminEmail ? 'Semua Cabang' : clip(savedMeta?.cabang || preferredCabang || 'Bogor', 60),
    statusAkun: isAdminEmail ? 'Aktif' : 'Menunggu',
  };

  try {
    await setDoc(doc(db, 'userProfiles', fbUser.uid), {
      ...profile,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    currentProfile = profile;
    return profile;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export interface SyncCallbacks {
  onStatus?: (msg: string, tone: 'ok' | 'sync' | 'warn') => void;
  onProfileUpdate?: (profile: UserProfileRecord) => void;
  onFinance?: (items: Record<string, unknown>[]) => void;
  onBudgets?: (items: Record<string, unknown>[]) => void;
  onProposals?: (items: Record<string, unknown>[]) => void;
  onSettlements?: (items: Record<string, unknown>[]) => void;
  onParafs?: (map: Record<string, Record<string, SigEntry>>) => void;
  onSettings?: (settingId: string, payload: unknown[]) => void;
  onNotifications?: (items: Record<string, unknown>[]) => void;
  onRombonganRabs?: (items: Record<string, unknown>[]) => void;
  onRombonganLpjs?: (items: Record<string, unknown>[]) => void;
  onAuditLogs?: (items: Record<string, unknown>[]) => void;
  onUsers?: (items: UserProfileRecord[]) => void;
}

function canReadAllBranches(profile: UserProfileRecord | null): boolean {
  if (!profile) return false;
  return (
    isBootstrappedAdminEmail(profile.email) ||
    profile.roleFinal === 'Administrator' ||
    profile.roleFinal === 'Manajemen' ||
    isFinanceManajemenProfile(profile) ||
    (profile.divisi === 'Keuangan' && profile.cabang === 'Semua Cabang')
  );
}

function canViewFinanceReport(profile: UserProfileRecord): boolean {
  if (isBootstrappedAdminEmail(profile.email) || profile.roleFinal === 'Administrator') return true;
  if (profile.divisi === 'Keuangan') return true;
  if (profile.roleFinal === 'Kepala Cabang') return true;
  const sub = String(profile.subDivisi || '');
  if (sub === 'Manajer BOT' || sub === 'Manajer Komersial' || sub === 'Manajer Keuangan') return true;
  if (/^manajer\b/i.test(sub)) return true;
  return false;
}

function startRealtimeSync(profile: UserProfileRecord, callbacks: SyncCallbacks): void {
  stopRealtimeSync();
  if (!authReady || !auth.currentUser || profile.statusAkun !== 'Aktif') return;

  const allBranches = canReadAllBranches(profile);
  const canSeeFinance = canViewFinanceReport(profile);
  const branchScope = (extra?: QueryConstraint[], maxDocs = 200): QueryConstraint[] => {
    const arr: QueryConstraint[] = [];
    if (!allBranches) {
      arr.push(where('Cabang', '==', profile.cabang));
    }
    if (extra) arr.push(...extra);
    arr.push(limit(maxDocs));
    return arr;
  };

  callbacks.onStatus?.('Terhubung Cloud Real-Time', 'ok');

  // 0. Sinkronkan profil akun sendiri secara real-time agar perubahan divisi/role langsung aktif
  try {
    activeUnsubs.push(
      onSnapshot(
        doc(db, 'userProfiles', profile.uid),
        (snap) => {
          if (snap.exists()) {
            const fresh = snap.data() as UserProfileRecord;
            currentProfile = fresh;
            callbacks.onProfileUpdate?.(fresh);
          }
        },
        () => {
          // ignore transient listener error
        },
      ),
    );
  } catch {
    // ignore
  }

  // 1. financeRecords (khusus Manajer & Administrator)
  if (canSeeFinance) {
    try {
      const qFin = query(collection(db, 'financeRecords'), ...branchScope(undefined, 600));
      activeUnsubs.push(
        onSnapshot(
          qFin,
          (snap) => {
            const items = snap.docs.map((d) => ({ ...d.data(), recordId: d.id }));
            callbacks.onFinance?.(items);
          },
          (error) => {
            callbacks.onStatus?.('Akses Cloud Dibatasi', 'warn');
            handleFirestoreError(error, OperationType.LIST, 'financeRecords');
          },
        ),
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'financeRecords');
    }
  } else {
    callbacks.onFinance?.([]);
  }

  // 2. budgetTargets (9 cabang x 4 pos x 12 bulan x multi-tahun -> bounded limit 1500)
  try {
    const qBgt = query(collection(db, 'budgetTargets'), ...branchScope(undefined, 1500));
    activeUnsubs.push(
      onSnapshot(
        qBgt,
        (snap) => {
          const items = snap.docs.map((d) => ({ ...d.data(), recordId: d.id }));
          callbacks.onBudgets?.(items);
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'budgetTargets'),
      ),
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'budgetTargets');
  }

  // 3. rabProposals (bounded limit 1000 agar dokumen periode akhir tahun tidak terpotong)
  try {
    const qRab = query(collection(db, 'rabProposals'), ...branchScope(undefined, 1000));
    activeUnsubs.push(
      onSnapshot(
        qRab,
        (snap) => {
          const items = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
          callbacks.onProposals?.(items);
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'rabProposals'),
      ),
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'rabProposals');
  }

  // 4. lpjSettlements (bounded limit 1000)
  try {
    const qLpj = query(collection(db, 'lpjSettlements'), ...branchScope(undefined, 1000));
    activeUnsubs.push(
      onSnapshot(
        qLpj,
        (snap) => {
          const items = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
          callbacks.onSettlements?.(items);
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'lpjSettlements'),
      ),
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'lpjSettlements');
  }

  // 5. docParafs (bounded limit 500)
  try {
    const qParaf = query(collection(db, 'docParafs'), ...branchScope(undefined, 500));
    activeUnsubs.push(
      onSnapshot(
        qParaf,
        (snap) => {
          const map: Record<string, Record<string, SigEntry>> = {};
          snap.docs.forEach((d) => {
            const data = d.data() as Record<string, unknown>;
            const docNo = String(data.docNo || '').trim();
            if (!docNo) return;
            const entry: Record<string, SigEntry> = {};
            for (const slot of ['pic', 'kacab', 'bot', 'komersil', 'dirut']) {
              const cleaned = cleanSigEntry(data[slot]);
              if (cleaned) entry[slot] = cleaned;
            }
            map[docNo] = entry;
          });
          callbacks.onParafs?.(map);
        },
        (error) => handleFirestoreError(error, OperationType.LIST, 'docParafs'),
      ),
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'docParafs');
  }

  // 6. appSettings (real-time onSnapshot pada 5 dokumen konfigurasi agar broadcast & ketersediaan staf langsung sinkron ke semua user)
  const settingsIds = ['apps', 'broadcasts', 'complianceItems', 'staffAvailability', 'branchBep'];
  try {
    const qSettings = query(
      collection(db, 'appSettings'),
      where('settingId', 'in', settingsIds),
      limit(10),
    );
    activeUnsubs.push(
      onSnapshot(
        qSettings,
        (snap) => {
          snap.docs.forEach((d) => {
            const data = d.data() as Record<string, unknown>;
            const sid = String(data.settingId || d.id);
            const payload = data.payload;
            if (Array.isArray(payload) && payload.length) {
              callbacks.onSettings?.(sid, payload);
            }
          });
        },
        (error) => {
          console.warn('appSettings real-time listener warning:', error);
        },
      ),
    );
  } catch (error) {
    console.warn('appSettings real-time setup skipped:', error);
  }

  // 7. notifications (bounded real-time feed)
  try {
    const notifConstraints: QueryConstraint[] = [];
    if (!allBranches) {
      notifConstraints.push(where('cabang', 'in', [profile.cabang, 'Semua Cabang']));
    }
    notifConstraints.push(limit(50));
    const qNotif = query(collection(db, 'notifications'), ...notifConstraints);
    activeUnsubs.push(
      onSnapshot(
        qNotif,
        (snap) => {
          const items = snap.docs
            .map((d) => ({ ...d.data(), id: d.id } as Record<string, unknown>))
            .sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));
          callbacks.onNotifications?.(items);
        },
        (error) => {
          console.warn('Notifications listener warning:', error);
        },
      ),
    );
  } catch (error) {
    console.warn('Notifications setup skipped:', error);
  }

  // 8. rombonganRabs
  try {
    const qRoRab = query(collection(db, 'rombonganRabs'), ...branchScope(undefined, 500));
    activeUnsubs.push(
      onSnapshot(
        qRoRab,
        (snap) => {
          const items = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
          callbacks.onRombonganRabs?.(items);
        },
        (error) => console.warn('rombonganRabs listener warning:', error),
      ),
    );
  } catch (error) {
    console.warn('rombonganRabs setup skipped:', error);
  }

  // 9. rombonganLpjs
  try {
    const qRoLpj = query(collection(db, 'rombonganLpjs'), ...branchScope(undefined, 500));
    activeUnsubs.push(
      onSnapshot(
        qRoLpj,
        (snap) => {
          const items = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
          callbacks.onRombonganLpjs?.(items);
        },
        (error) => console.warn('rombonganLpjs listener warning:', error),
      ),
    );
  } catch (error) {
    console.warn('rombonganLpjs setup skipped:', error);
  }

  // 10. Admin-only real-time streams (auditLogs & userProfiles)
  const isAdm = profile.roleFinal === 'Administrator' || isBootstrappedAdminEmail(profile.email);
  if (isAdm) {
    try {
      const qAudit = query(
        collection(db, 'auditLogs'),
        where('status', 'in', ['Berhasil', 'Peringatan', 'Ditolak']),
        limit(100),
      );
      activeUnsubs.push(
        onSnapshot(
          qAudit,
          (snap) => {
            const items = snap.docs
              .map((d) => {
                const raw = d.data() as Record<string, unknown>;
                const ts = raw.createdAt as Timestamp | undefined;
                const ms = ts && typeof ts.toMillis === 'function' ? ts.toMillis() : 0;
                const waktu = ms
                  ? new Date(ms).toLocaleString('id-ID', {
                      day: '2-digit',
                      month: '2-digit',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : '-';
                return {
                  id: d.id,
                  _ms: ms,
                  Timestamp: waktu,
                  waktu,
                  NIK: String(raw.actorUid || '').slice(0, 12),
                  Nama_Lengkap: String(raw.actorName || '-'),
                  Role: String(raw.role || '-'),
                  Aktivitas: String(raw.activity || '-'),
                  Status: String(raw.status || 'Berhasil'),
                };
              })
              .sort((a, b) => Number(b._ms || 0) - Number(a._ms || 0));
            callbacks.onAuditLogs?.(items);
          },
          (error) => console.warn('auditLogs listener warning:', error),
        ),
      );
    } catch (error) {
      console.warn('auditLogs setup skipped:', error);
    }

    try {
      const qUsers = query(collection(db, 'userProfiles'), limit(100));
      activeUnsubs.push(
        onSnapshot(
          qUsers,
          (snap) => {
            const users = snap.docs
              .map((d) => d.data() as UserProfileRecord)
              .sort((a, b) => {
                const order = { Menunggu: 0, Aktif: 1, Nonaktif: 2 } as const;
                const oa = order[a.statusAkun] ?? 3;
                const ob = order[b.statusAkun] ?? 3;
                if (oa !== ob) return oa - ob;
                return String(a.namaLengkap || '').localeCompare(String(b.namaLengkap || ''));
              });
            callbacks.onUsers?.(users);
          },
          (error) => console.warn('userProfiles listener warning:', error),
        ),
      );
    } catch (error) {
      console.warn('userProfiles setup skipped:', error);
    }
  }
}

function isFinanceManajemenProfile(profile: UserProfileRecord | null): boolean {
  return Boolean(
    profile
      && profile.divisi === 'Keuangan'
      && (profile.roleFinal === 'Manajemen' || profile.subDivisi === 'Manajer Keuangan'),
  );
}

function isRabApproverProfile(profile: UserProfileRecord | null): boolean {
  return Boolean(profile && profile.roleFinal === 'Manajemen' && profile.divisi !== 'Keuangan');
}

function normalizePeriodeYYYYMM(rawPeriode: unknown, tahun: number, bulan: number): string {
  const s = String(rawPeriode || '').trim();
  return /^[0-9]{4}-[0-9]{2}$/.test(s) ? s : safePeriod(tahun, bulan);
}

async function getDocFresh(ref: ReturnType<typeof doc>) {
  try {
    return await getDocFromServer(ref);
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    const msg = err instanceof Error ? err.message : String(err);
    if (code === 'unavailable' || msg.includes('offline') || msg.includes('Failed to get document from server')) {
      return await getDoc(ref);
    }
    throw err;
  }
}

async function upsertFinanceRecord(raw: Record<string, unknown>): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !currentProfile || currentProfile.statusAkun !== 'Aktif') {
    throw new Error('Sesi akun Cloud belum aktif. Silakan masuk ulang.');
  }
  const cabang = clip(raw.Cabang || 'Bogor', 60);
  const tahun = safeInt(raw.Tahun, 2020, 2100, new Date().getFullYear());
  const bulan = safeInt(raw.Bulan, 0, 12, 0);
  const recordId = sanitizeId(raw.recordId ? String(raw.recordId) : `fin_${cabang}_${tahun}_${bulan}`);
  const periode = normalizePeriodeYYYYMM(raw.Periode, tahun, bulan);
  const pendReg = safeNum(raw.Pendapatan_Reguler, 0);
  const pendRom = safeNum(raw.Pendapatan_Rombongan, 0);
  const hasSplit = raw.Pendapatan_Reguler !== undefined || raw.Pendapatan_Rombongan !== undefined;
  const pendapatan = safeNum(raw.Pendapatan ?? raw.Omzet ?? (hasSplit ? pendReg + pendRom : 0), 0);
  const beban = safeNum(raw.Beban ?? raw.Total_Beban ?? raw.Pengeluaran, 0);
  const mom = Number.isFinite(Number(raw.MoM_Persen)) ? Number(raw.MoM_Persen) : 0;
  const yoy = Number.isFinite(Number(raw.YoY_Persen)) ? Number(raw.YoY_Persen) : 0;
  const statusClosing = clip(raw.Status_Closing || 'Selesai', 40);
  const catatan = clip(raw.Catatan ?? raw.Catatan_Analisa, 500);
  const rekomendasi = clip(raw.Rekomendasi, 500);
  const path = `financeRecords/${recordId}`;
  const ref = doc(db, 'financeRecords', recordId);
  let existsOnServer = false;
  try {
    const snap = await getDocFresh(ref);
    existsOnServer = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
  try {
    if (existsOnServer) {
      await updateDoc(ref, {
        Periode: periode,
        Tahun: tahun,
        Bulan: bulan,
        Cabang: cabang,
        Pendapatan: pendapatan,
        Pendapatan_Reguler: hasSplit ? pendReg : pendapatan,
        Pendapatan_Rombongan: hasSplit ? pendRom : 0,
        Beban: beban,
        Laba: Number.isFinite(Number(raw.Laba)) ? Number(raw.Laba) : pendapatan - beban,
        BEP: safeNum(raw.BEP, 0),
        Pajak: safeNum(raw.Pajak, 0),
        MoM_Persen: mom,
        YoY_Persen: yoy,
        Status_Closing: statusClosing,
        Catatan: catatan,
        Rekomendasi: rekomendasi,
        updatedBy: clip(currentProfile.namaLengkap, 120) || 'Admin',
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        recordId,
        Periode: periode,
        Tahun: tahun,
        Bulan: bulan,
        Cabang: cabang,
        Pendapatan: pendapatan,
        Pendapatan_Reguler: hasSplit ? pendReg : pendapatan,
        Pendapatan_Rombongan: hasSplit ? pendRom : 0,
        Beban: beban,
        Laba: Number.isFinite(Number(raw.Laba)) ? Number(raw.Laba) : pendapatan - beban,
        BEP: safeNum(raw.BEP, 0),
        Pajak: safeNum(raw.Pajak, 0),
        MoM_Persen: mom,
        YoY_Persen: yoy,
        Status_Closing: statusClosing,
        Catatan: catatan,
        Rekomendasi: rekomendasi,
        ownerId: uid,
        updatedBy: clip(currentProfile.namaLengkap, 120) || 'Admin',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existsOnServer ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

async function upsertBudgetTarget(raw: Record<string, unknown>): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !currentProfile || currentProfile.statusAkun !== 'Aktif') {
    throw new Error('Sesi akun Cloud belum aktif. Silakan masuk ulang.');
  }
  const cabang = clip(raw.Cabang || 'Bogor', 60);
  const tahun = safeInt(raw.Tahun, 2020, 2100, new Date().getFullYear());
  const bulan = safeInt(raw.Bulan, 0, 12, 0);
  const pos = safePos(raw.Pos_Anggaran);
  const recordId = sanitizeId(raw.recordId ? String(raw.recordId) : `bgt_${cabang}_${tahun}_${bulan}_${pos}`);
  const periode = normalizePeriodeYYYYMM(raw.Periode, tahun, bulan);
  const nominal = safeNum(raw.Nominal ?? raw.Pagu ?? raw.Pagu_Awal ?? raw.Anggaran, 0);
  const path = `budgetTargets/${recordId}`;
  const ref = doc(db, 'budgetTargets', recordId);
  let existsOnServer = false;
  try {
    const snap = await getDocFresh(ref);
    existsOnServer = snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
  try {
    if (existsOnServer) {
      await updateDoc(ref, {
        Periode: periode,
        Tahun: tahun,
        Bulan: bulan,
        Cabang: cabang,
        Pos_Anggaran: pos,
        Nominal: nominal,
        Pagu: nominal,
        updatedBy: clip(currentProfile.namaLengkap, 120) || 'Admin',
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        recordId,
        Periode: periode,
        Tahun: tahun,
        Bulan: bulan,
        Cabang: cabang,
        Pos_Anggaran: pos,
        Nominal: nominal,
        Pagu: nominal,
        ownerId: uid,
        updatedBy: clip(currentProfile.namaLengkap, 120) || 'Admin',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existsOnServer ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

function buildProposalPayload(raw: Record<string, unknown>, id: string, ownerId: string) {
  const revMetaRaw = typeof raw.revisionMeta === 'string'
    ? raw.revisionMeta
    : (raw.revisionMeta && typeof raw.revisionMeta === 'object' ? JSON.stringify(raw.revisionMeta) : '');
  const mgmtNote = clip(raw.catatanMgmt !== undefined ? raw.catatanMgmt : raw.catatan, 500);
  return {
    id,
    rabNo: clip(raw.rabNo || 'KILC/BOGOR/RAB-OPS/2026/01/001', 100),
    Cabang: clip(raw.Cabang || 'Bogor', 60),
    Tahun: safeInt(raw.Tahun, 2020, 2100, new Date().getFullYear()),
    Bulan: safeInt(raw.Bulan, 0, 12, 0),
    Pos_Anggaran: safePos(raw.Pos_Anggaran),
    docPos: safePos(raw.docPos || raw.Pos_Anggaran),
    isListrikMember: Boolean(raw.isListrikMember),
    deskripsi: clip(raw.deskripsi || '-', 500),
    qty: safeNum(raw.qty, 0.01, 1000000),
    harga: safeNum(raw.harga, 0, 100000000000),
    pic: clip(raw.pic, 120),
    vendor: clip(raw.vendor, 160),
    itemNote: clip(raw.itemNote, 500),
    catatan: mgmtNote,
    catatanMgmt: mgmtNote,
    revisionMeta: clip(revMetaRaw, 2000),
    status: safeStatus(raw.status),
    bankName: clip(raw.bankName, 80),
    bankAccount: clip(raw.bankAccount, 60),
    bankHolder: clip(raw.bankHolder, 120),
    ownerId,
  };
}

async function upsertProposal(raw: Record<string, unknown>): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !currentProfile || currentProfile.statusAkun !== 'Aktif') {
    throw new Error('Sesi akun Cloud belum aktif. Silakan masuk ulang.');
  }
  const id = sanitizeId(String(raw.id || ''), 'rab');
  const path = `rabProposals/${id}`;
  const ref = doc(db, 'rabProposals', id);
  let snap;
  try {
    snap = await getDocFresh(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
  const revMetaRaw = typeof raw.revisionMeta === 'string'
    ? raw.revisionMeta
    : (raw.revisionMeta && typeof raw.revisionMeta === 'object' ? JSON.stringify(raw.revisionMeta) : '');
  const mgmtNote = clip(raw.catatanMgmt !== undefined ? raw.catatanMgmt : raw.catatan, 500);
  const existing = snap.exists() ? snap.data() : null;
  try {
    if (existing) {
      const role = currentProfile.roleFinal;
      if (role === 'Administrator' || isBootstrappedAdminEmail(currentProfile.email)) {
        const full = buildProposalPayload(raw, id, String(existing.ownerId || uid));
        const { id: _i, ownerId: _o, ...rest } = full;
        await updateDoc(ref, { ...rest, updatedAt: serverTimestamp() });
      } else if (isRabApproverProfile(currentProfile)) {
        await updateDoc(ref, {
          catatan: mgmtNote,
          catatanMgmt: mgmtNote,
          revisionMeta: clip(revMetaRaw, 2000),
          status: safeStatus(raw.status),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          deskripsi: clip(raw.deskripsi || '-', 500),
          qty: safeNum(raw.qty, 0.01, 1000000),
          harga: safeNum(raw.harga, 0, 100000000000),
          pic: clip(raw.pic, 120),
          vendor: clip(raw.vendor, 160),
          itemNote: clip(raw.itemNote, 500),
          status: safeStatus(raw.status) === 'Submit' ? 'Submit' : 'Pending',
          bankName: clip(raw.bankName, 80),
          bankAccount: clip(raw.bankAccount, 60),
          bankHolder: clip(raw.bankHolder, 120),
          isListrikMember: Boolean(raw.isListrikMember),
          Pos_Anggaran: safePos(raw.Pos_Anggaran),
          revisionMeta: clip(revMetaRaw, 2000),
          updatedAt: serverTimestamp(),
        });
      }
    } else {
      const payload = buildProposalPayload(raw, id, uid);
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existing ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

async function deleteProposal(idRaw: string): Promise<void> {
  if (!auth.currentUser || !currentProfile || currentProfile.statusAkun !== 'Aktif') {
    throw new Error('Sesi akun Cloud belum aktif. Silakan masuk ulang.');
  }
  const id = sanitizeId(idRaw, 'rab');
  try {
    await deleteDoc(doc(db, 'rabProposals', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `rabProposals/${id}`);
  }
}

function buildSettlementPayload(raw: Record<string, unknown>, id: string, ownerId: string) {
  return {
    id,
    lpjNo: clip(raw.lpjNo || 'KILC/BOGOR/LPJ-OPS/2026/01/001', 100),
    rabNo: clip(raw.rabNo, 100),
    Cabang: clip(raw.Cabang || 'Bogor', 60),
    Tahun: safeInt(raw.Tahun, 2020, 2100, new Date().getFullYear()),
    Bulan: safeInt(raw.Bulan, 0, 12, 0),
    Pos_Anggaran: safePos(raw.Pos_Anggaran),
    docPos: safePos(raw.docPos || raw.Pos_Anggaran),
    isListrikMember: Boolean(raw.isListrikMember),
    deskripsi: clip(raw.deskripsi || '-', 500),
    qty: safeNum(raw.qty, 0.01, 1000000),
    harga: safeNum(raw.harga, 0, 100000000000),
    pic: clip(raw.pic, 120),
    vendor: clip(raw.vendor, 160),
    buktiUrl: clip(raw.buktiUrl, 600),
    checkedKeuangan: Boolean(raw.checkedKeuangan),
    catatanKeuangan: clip(raw.catatanKeuangan, 500),
    lockedBy: clip(raw.lockedBy, 120),
    lockedAt: clip(raw.lockedAt, 60),
    ownerId,
  };
}

async function upsertSettlement(raw: Record<string, unknown>): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !currentProfile || currentProfile.statusAkun !== 'Aktif') {
    throw new Error('Sesi akun Cloud belum aktif. Silakan masuk ulang.');
  }
  const id = sanitizeId(String(raw.id || ''), 'lpj');
  const path = `lpjSettlements/${id}`;
  const ref = doc(db, 'lpjSettlements', id);
  let snap;
  try {
    snap = await getDocFresh(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
  const existing = snap.exists() ? snap.data() : null;
  try {
    if (existing) {
      if (existing.checkedKeuangan === true) return; // permanent lock
      const isAdm = currentProfile.roleFinal === 'Administrator' || isBootstrappedAdminEmail(currentProfile.email);
      const isFinMgr = isFinanceManajemenProfile(currentProfile);
      const isFin = currentProfile.divisi === 'Keuangan';
      const isChecked = Boolean(raw.checkedKeuangan ?? raw.cek);
      if (isAdm || isFinMgr) {
        await updateDoc(ref, {
          checkedKeuangan: isChecked,
          catatanKeuangan: clip(raw.catatanKeuangan, 500),
          lockedBy: clip(raw.lockedBy, 120),
          lockedAt: clip(raw.lockedAt, 60),
          deskripsi: clip(raw.deskripsi || '-', 500),
          qty: safeNum(raw.qty, 0.01, 1000000),
          harga: safeNum(raw.harga, 0, 100000000000),
          pic: clip(raw.pic, 120),
          vendor: clip(raw.vendor, 160),
          buktiUrl: clip(raw.buktiUrl, 600),
          updatedAt: serverTimestamp(),
        });
      } else if (isFin && (isChecked || raw.catatanKeuangan !== undefined)) {
        await updateDoc(ref, {
          checkedKeuangan: isChecked,
          catatanKeuangan: clip(raw.catatanKeuangan, 500),
          lockedBy: clip(raw.lockedBy, 120),
          lockedAt: clip(raw.lockedAt, 60),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          deskripsi: clip(raw.deskripsi || '-', 500),
          qty: safeNum(raw.qty, 0.01, 1000000),
          harga: safeNum(raw.harga, 0, 100000000000),
          pic: clip(raw.pic, 120),
          vendor: clip(raw.vendor, 160),
          buktiUrl: clip(raw.buktiUrl, 600),
          isListrikMember: Boolean(raw.isListrikMember),
          Pos_Anggaran: safePos(raw.Pos_Anggaran),
          updatedAt: serverTimestamp(),
        });
      }
    } else {
      const isAdmOrFinMgr = currentProfile.roleFinal === 'Administrator'
        || isBootstrappedAdminEmail(currentProfile.email)
        || isFinanceManajemenProfile(currentProfile);
      const isChecked = Boolean(raw.checkedKeuangan ?? raw.cek);
      const payload = buildSettlementPayload(
        { ...raw, checkedKeuangan: isAdmOrFinMgr ? isChecked : false },
        id,
        uid,
      );
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, existing ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

async function deleteSettlement(idRaw: string): Promise<void> {
  if (!auth.currentUser || !currentProfile || currentProfile.statusAkun !== 'Aktif') {
    throw new Error('Sesi akun Cloud belum aktif. Silakan masuk ulang.');
  }
  const id = sanitizeId(idRaw, 'lpj');
  try {
    await deleteDoc(doc(db, 'lpjSettlements', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `lpjSettlements/${id}`);
  }
}

async function upsertDocParaf(
  docNo: string,
  docPos: string,
  cabang: string,
  slotKey: 'pic' | 'kacab' | 'bot' | 'komersil' | 'dirut',
  entry: SigEntry | null,
): Promise<void> {
  if (!auth.currentUser || !currentProfile || currentProfile.statusAkun !== 'Aktif') return;
  const parafId = sanitizeId(docNo, 'paraf');
  const normPos = docPos === 'ALL' ? 'ALL' : safePos(docPos);
  const path = `docParafs/${parafId}`;
  const ref = doc(db, 'docParafs', parafId);
  let snap;
  try {
    snap = await getDocFresh(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
  const existsOnServer = snap.exists();
  try {
    if (existsOnServer) {
      await updateDoc(ref, {
        [slotKey]: entry ? cleanSigEntry(entry) : null,
        updatedAt: serverTimestamp(),
      });
    } else {
      const base = {
        parafId,
        docNo: clip(docNo, 100),
        docPos: normPos,
        Cabang: clip(cabang || 'Bogor', 60),
        pic: null as SigEntry | null,
        kacab: null as SigEntry | null,
        bot: null as SigEntry | null,
        komersil: null as SigEntry | null,
        dirut: null as SigEntry | null,
        updatedAt: serverTimestamp(),
      };
      base[slotKey] = entry ? cleanSigEntry(entry) : null;
      await setDoc(ref, base);
    }
  } catch (error) {
    handleFirestoreError(error, existsOnServer ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

async function saveSetting(settingId: string, payload: unknown[]): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !currentProfile) return;
  if (!['apps', 'broadcasts', 'complianceItems', 'staffAvailability', 'branchBep'].includes(settingId)) return;
  const isFinMgr = isFinanceManajemenProfile(currentProfile);
  const canSaveBranchBep = settingId === 'branchBep' && (isFinMgr || (currentProfile.divisi === 'Keuangan' && currentProfile.cabang === 'Semua Cabang'));
  const canSaveFinMgrSetting = (settingId === 'staffAvailability' || settingId === 'complianceItems') && isFinMgr;
  if (currentProfile.roleFinal !== 'Administrator' && !isBootstrappedAdminEmail(currentProfile.email) && !canSaveBranchBep && !canSaveFinMgrSetting) return;
  const path = `appSettings/${settingId}`;
  try {
    await setDoc(doc(db, 'appSettings', settingId), {
      settingId,
      payload: payload.slice(0, 200),
      updatedBy: uid,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

async function logAudit(activity: string, status: 'Berhasil' | 'Peringatan' | 'Ditolak' = 'Berhasil'): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !currentProfile || currentProfile.statusAkun !== 'Aktif') return;
  try {
    await addDoc(collection(db, 'auditLogs'), {
      actorUid: uid,
      actorName: clip(currentProfile.namaLengkap, 120),
      role: clip(`${currentProfile.divisi} / ${currentProfile.roleFinal}`, 80),
      activity: clip(activity, 300),
      status,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Audit log skipped:', error);
  }
}

async function pushNotification(raw: Record<string, unknown>): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !currentProfile || currentProfile.statusAkun !== 'Aktif') return;
  const id = sanitizeId(String(raw.id || `ntf_${Date.now()}_${Math.floor(Math.random() * 9999)}`), 'ntf');
  const validCats = ['rab', 'lpj', 'budget', 'finance', 'signature', 'warning'];
  const rawCat = String(raw.category || 'rab');
  const category = validCats.includes(rawCat) ? rawCat : 'rab';
  const rawPos = String(raw.docPos || 'ALL');
  const docPos = rawPos === 'ALL' ? 'ALL' : safePos(rawPos);
  const targetRoles = Array.isArray(raw.targetRoles)
    ? raw.targetRoles.map((v) => clip(v, 40)).filter(Boolean).slice(0, 10)
    : ['Administrator'];
  const targetSubs = Array.isArray(raw.targetSubs)
    ? raw.targetSubs.map((v) => clip(v, 60)).filter(Boolean).slice(0, 10)
    : ['ALL'];
  const createdAtMs = Math.max(1, Math.trunc(Number(raw.createdAtMs || Date.now())));
  const path = `notifications/${id}`;
  try {
    await setDoc(doc(db, 'notifications', id), {
      id,
      title: clip(raw.title || 'Aktivitas Baru', 120),
      message: clip(raw.message || '-', 400),
      category,
      docPos,
      cabang: clip(raw.cabang || 'Semua Cabang', 60),
      targetRoles,
      targetSubs,
      targetTab: clip(raw.targetTab || 'budget', 40),
      targetSubTab: clip(raw.targetSubTab || '', 40),
      refDocNo: clip(raw.refDocNo || '', 100),
      actorUid: uid,
      actorName: clip(currentProfile.namaLengkap || 'Pengguna KILC', 120),
      createdAtMs,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Notification push skipped:', path, error);
  }
}

function buildRombonganRabPayload(raw: Record<string, unknown>, id: string, ownerId: string) {
  return {
    id,
    rabNo: clip(raw.rabNo || 'KILC/BOGOR/RAB-RO/2026/12/001', 100),
    Cabang: clip(raw.Cabang || 'Bogor', 60),
    Tahun: safeInt(raw.Tahun, 2020, 2100, new Date().getFullYear()),
    Bulan: safeInt(raw.Bulan, 0, 12, 0),
    tipeRo: clip(raw.tipeRo || 'Rombongan', 60),
    program: clip(raw.program || '', 80),
    paket: clip(raw.paket || 'Non Camp', 40),
    namaLembaga: clip(raw.namaLembaga || '-', 160),
    periodeMulai: clip(raw.periodeMulai, 20),
    periodeAkhir: clip(raw.periodeAkhir, 20),
    dpDate: clip(raw.dpDate, 20),
    dpNominal: safeNum(raw.dpNominal, 0, 100000000000),
    pelunasanDate: clip(raw.pelunasanDate, 20),
    pelunasanNominal: safeNum(raw.pelunasanNominal, 0, 100000000000),
    rekeningBayar: clip(raw.rekeningBayar, 180),
    picRo: clip(raw.picRo, 120),
    totalRo: safeInt(raw.totalRo, 0, 100000, 0),
    totalBr: safeInt(raw.totalBr, 0, 100000, 0),
    totalPendapatan: safeNum(raw.totalPendapatan, 0, 100000000000),
    totalAnggaran: safeNum(raw.totalAnggaran, 0, 100000000000),
    estimasiLaba: Number.isFinite(Number(raw.estimasiLaba)) ? Number(raw.estimasiLaba) : 0,
    marginPct: Number.isFinite(Number(raw.marginPct)) ? Number(raw.marginPct) : 0,
    status: safeStatus(raw.status),
    catatan: clip(raw.catatan, 500),
    catatanMgmt: clip(raw.catatanMgmt, 500),
    bankName: clip(raw.bankName, 80),
    bankAccount: clip(raw.bankAccount, 60),
    bankHolder: clip(raw.bankHolder, 120),
    payloadJson: clip(raw.payloadJson || '{}', 18000),
    ownerId,
  };
}

async function upsertRombonganRab(raw: Record<string, unknown>): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !currentProfile || currentProfile.statusAkun !== 'Aktif') {
    throw new Error('Sesi akun Cloud belum aktif. Silakan masuk ulang.');
  }
  const id = sanitizeId(String(raw.id || ''), 'rorab');
  const path = `rombonganRabs/${id}`;
  const ref = doc(db, 'rombonganRabs', id);
  let snap;
  try {
    snap = await getDocFresh(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
  const existing = snap.exists() ? snap.data() : null;
  try {
    if (existing) {
      const role = currentProfile.roleFinal;
      if (role === 'Administrator' || isBootstrappedAdminEmail(currentProfile.email)) {
        const full = buildRombonganRabPayload(raw, id, String(existing.ownerId || uid));
        const { id: _i, ownerId: _o, ...rest } = full;
        await updateDoc(ref, { ...rest, updatedAt: serverTimestamp() });
      } else if (isRabApproverProfile(currentProfile)) {
        await updateDoc(ref, {
          status: safeStatus(raw.status),
          catatanMgmt: clip(raw.catatanMgmt, 500),
          updatedAt: serverTimestamp(),
        });
      } else {
        const full = buildRombonganRabPayload(raw, id, String(existing.ownerId || uid));
        const { id: _i, ownerId: _o, rabNo: _r, Cabang: _c, catatanMgmt: _cm, ...rest } = full;
        await updateDoc(ref, {
          ...rest,
          status: safeStatus(raw.status) === 'Submit' ? 'Submit' : 'Pending',
          updatedAt: serverTimestamp(),
        });
      }
    } else {
      const payload = buildRombonganRabPayload(raw, id, uid);
      await setDoc(ref, { ...payload, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    }
  } catch (error) {
    handleFirestoreError(error, existing ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

async function deleteRombonganRab(idRaw: string): Promise<void> {
  if (!auth.currentUser || !currentProfile || currentProfile.statusAkun !== 'Aktif') return;
  const id = sanitizeId(idRaw, 'rorab');
  try {
    await deleteDoc(doc(db, 'rombonganRabs', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `rombonganRabs/${id}`);
  }
}

function buildRombonganLpjPayload(raw: Record<string, unknown>, id: string, ownerId: string) {
  return {
    id,
    lpjNo: clip(raw.lpjNo || 'KILC/BOGOR/LPJ-RO/2026/12/001', 100),
    rabNo: clip(raw.rabNo || 'KILC/BOGOR/RAB-RO/2026/12/001', 100),
    Cabang: clip(raw.Cabang || 'Bogor', 60),
    Tahun: safeInt(raw.Tahun, 2020, 2100, new Date().getFullYear()),
    Bulan: safeInt(raw.Bulan, 0, 12, 0),
    namaLembaga: clip(raw.namaLembaga || '-', 160),
    periodeMulai: clip(raw.periodeMulai, 20),
    periodeAkhir: clip(raw.periodeAkhir, 20),
    picRo: clip(raw.picRo, 120),
    totalPendapatan: safeNum(raw.totalPendapatan, 0, 100000000000),
    totalBiaya: safeNum(raw.totalBiaya, 0, 100000000000),
    realisasiLaba: Number.isFinite(Number(raw.realisasiLaba)) ? Number(raw.realisasiLaba) : 0,
    marginPct: Number.isFinite(Number(raw.marginPct)) ? Number(raw.marginPct) : 0,
    rabTotalPendapatan: safeNum(raw.rabTotalPendapatan, 0, 100000000000),
    rabTotalAnggaran: safeNum(raw.rabTotalAnggaran, 0, 100000000000),
    buktiUrl: clip(raw.buktiUrl, 600),
    catatan: clip(raw.catatan, 500),
    catatanKeuangan: clip(raw.catatanKeuangan, 500),
    checkedKeuangan: Boolean(raw.checkedKeuangan),
    lockedBy: clip(raw.lockedBy, 120),
    lockedAt: clip(raw.lockedAt, 60),
    payloadJson: clip(raw.payloadJson || '{}', 18000),
    ownerId,
  };
}

async function upsertRombonganLpj(raw: Record<string, unknown>): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !currentProfile || currentProfile.statusAkun !== 'Aktif') {
    throw new Error('Sesi akun Cloud belum aktif. Silakan masuk ulang.');
  }
  const id = sanitizeId(String(raw.id || ''), 'rolpj');
  const path = `rombonganLpjs/${id}`;
  const ref = doc(db, 'rombonganLpjs', id);
  let snap;
  try {
    snap = await getDocFresh(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
  const existing = snap.exists() ? snap.data() : null;
  try {
    if (existing) {
      if (existing.checkedKeuangan === true) return;
      const isAdm = currentProfile.roleFinal === 'Administrator' || isBootstrappedAdminEmail(currentProfile.email);
      const isFinMgr = isFinanceManajemenProfile(currentProfile);
      const isFin = currentProfile.divisi === 'Keuangan';
      if (isAdm || isFinMgr) {
        await updateDoc(ref, {
          checkedKeuangan: Boolean(raw.checkedKeuangan),
          catatanKeuangan: clip(raw.catatanKeuangan, 500),
          lockedBy: clip(raw.lockedBy, 120),
          lockedAt: clip(raw.lockedAt, 60),
          namaLembaga: clip(raw.namaLembaga || '-', 160),
          periodeMulai: clip(raw.periodeMulai, 20),
          periodeAkhir: clip(raw.periodeAkhir, 20),
          picRo: clip(raw.picRo, 120),
          totalPendapatan: safeNum(raw.totalPendapatan, 0, 100000000000),
          totalBiaya: safeNum(raw.totalBiaya, 0, 100000000000),
          realisasiLaba: Number.isFinite(Number(raw.realisasiLaba)) ? Number(raw.realisasiLaba) : 0,
          marginPct: Number.isFinite(Number(raw.marginPct)) ? Number(raw.marginPct) : 0,
          buktiUrl: clip(raw.buktiUrl, 600),
          catatan: clip(raw.catatan, 500),
          payloadJson: clip(raw.payloadJson || '{}', 18000),
          updatedAt: serverTimestamp(),
        });
      } else if (isFin && raw._verifyOnly === true) {
        await updateDoc(ref, {
          checkedKeuangan: Boolean(raw.checkedKeuangan),
          catatanKeuangan: clip(raw.catatanKeuangan, 500),
          lockedBy: clip(raw.lockedBy, 120),
          lockedAt: clip(raw.lockedAt, 60),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(ref, {
          Tahun: safeInt(raw.Tahun, 2020, 2100, new Date().getFullYear()),
          Bulan: safeInt(raw.Bulan, 0, 12, 0),
          namaLembaga: clip(raw.namaLembaga || '-', 160),
          periodeMulai: clip(raw.periodeMulai, 20),
          periodeAkhir: clip(raw.periodeAkhir, 20),
          picRo: clip(raw.picRo, 120),
          totalPendapatan: safeNum(raw.totalPendapatan, 0, 100000000000),
          totalBiaya: safeNum(raw.totalBiaya, 0, 100000000000),
          realisasiLaba: Number.isFinite(Number(raw.realisasiLaba)) ? Number(raw.realisasiLaba) : 0,
          marginPct: Number.isFinite(Number(raw.marginPct)) ? Number(raw.marginPct) : 0,
          buktiUrl: clip(raw.buktiUrl, 600),
          catatan: clip(raw.catatan, 500),
          payloadJson: clip(raw.payloadJson || '{}', 18000),
          updatedAt: serverTimestamp(),
        });
      }
    } else {
      const isAdm = currentProfile.roleFinal === 'Administrator' || isBootstrappedAdminEmail(currentProfile.email) || isFinanceManajemenProfile(currentProfile);
      const payload = buildRombonganLpjPayload({ ...raw, checkedKeuangan: isAdm ? Boolean(raw.checkedKeuangan) : false }, id, uid);
      await setDoc(ref, { ...payload, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    }
  } catch (error) {
    handleFirestoreError(error, existing ? OperationType.UPDATE : OperationType.CREATE, path);
  }
}

async function deleteRombonganLpj(idRaw: string): Promise<void> {
  if (!auth.currentUser || !currentProfile || currentProfile.statusAkun !== 'Aktif') return;
  const id = sanitizeId(idRaw, 'rolpj');
  try {
    await deleteDoc(doc(db, 'rombonganLpjs', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `rombonganLpjs/${id}`);
  }
}

async function listUserProfiles(): Promise<UserProfileRecord[]> {
  if (!auth.currentUser || !currentProfile) return [];
  const isAdm = currentProfile.roleFinal === 'Administrator' || isBootstrappedAdminEmail(currentProfile.email);
  if (!isAdm) return [];
  try {
    const snap = await getDocs(query(collection(db, 'userProfiles'), limit(100)));
    return snap.docs.map((d) => d.data() as UserProfileRecord);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'userProfiles');
  }
}

async function updateUserProfileRole(
  targetUid: string,
  patch: Partial<Pick<UserProfileRecord, 'namaLengkap' | 'nik' | 'divisi' | 'subDivisi' | 'roleFinal' | 'cabang' | 'statusAkun'>>,
): Promise<void> {
  if (!auth.currentUser || !currentProfile) return;
  const isAdm = currentProfile.roleFinal === 'Administrator' || isBootstrappedAdminEmail(currentProfile.email);
  if (!isAdm) return;
  const cleanId = sanitizeId(targetUid, 'usr');
  const path = `userProfiles/${cleanId}`;
  try {
    const updateData: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (patch.namaLengkap) updateData.namaLengkap = clip(patch.namaLengkap, 120);
    if (patch.nik) updateData.nik = clip(patch.nik, 40);
    if (patch.divisi && (VALID_DIVISI as readonly string[]).includes(patch.divisi)) updateData.divisi = patch.divisi;
    if (typeof patch.subDivisi === 'string') updateData.subDivisi = clip(patch.subDivisi, 60);
    if (patch.roleFinal && (VALID_ROLES as readonly string[]).includes(patch.roleFinal)) updateData.roleFinal = patch.roleFinal;
    if (patch.cabang) updateData.cabang = clip(patch.cabang, 60);
    if (patch.statusAkun && (VALID_AKUN_STATUS as readonly string[]).includes(patch.statusAkun)) updateData.statusAkun = patch.statusAkun;
    await updateDoc(doc(db, 'userProfiles', cleanId), updateData);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

async function deleteUserProfile(targetUid: string): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid || !currentProfile) return;
  const isAdm = currentProfile.roleFinal === 'Administrator' || isBootstrappedAdminEmail(currentProfile.email);
  if (!isAdm) return;
  const cleanId = sanitizeId(targetUid, 'usr');
  if (cleanId === uid) throw new Error('Akun Administrator yang sedang login tidak dapat dihapus.');
  const path = `userProfiles/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'userProfiles', cleanId));
    void logAudit(`Menghapus profil pengguna Cloud (${cleanId})`, 'Berhasil');
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

async function updateMyProfile(patch: {
  namaLengkap: string;
  nik: string;
  defaultBankName?: string;
  defaultBankAccount?: string;
  defaultBankHolder?: string;
  digitalSignature?: string;
}): Promise<UserProfileRecord> {
  const uid = auth.currentUser?.uid;
  if (!uid || !currentProfile) throw new Error('Belum masuk ke akun Google Cloud.');
  const cleanName = clip(patch.namaLengkap, 120);
  const cleanNik = clip(patch.nik, 40);
  if (!cleanName) throw new Error('Nama lengkap wajib diisi.');
  if (!cleanNik) throw new Error('User Code wajib diisi.');
  const updatePayload: Record<string, unknown> = {
    namaLengkap: cleanName,
    nik: cleanNik,
    updatedAt: serverTimestamp(),
  };
  const profilePatch: Partial<UserProfileRecord> = {
    namaLengkap: cleanName,
    nik: cleanNik,
  };
  if (patch.defaultBankName !== undefined) {
    const val = clip(patch.defaultBankName, 80);
    updatePayload.defaultBankName = val;
    profilePatch.defaultBankName = val;
  }
  if (patch.defaultBankAccount !== undefined) {
    const val = clip(patch.defaultBankAccount, 60);
    updatePayload.defaultBankAccount = val;
    profilePatch.defaultBankAccount = val;
  }
  if (patch.defaultBankHolder !== undefined) {
    const val = clip(patch.defaultBankHolder, 120);
    updatePayload.defaultBankHolder = val;
    profilePatch.defaultBankHolder = val;
  }
  if (patch.digitalSignature !== undefined) {
    const val = cleanSignatureDataUrl(patch.digitalSignature);
    updatePayload.digitalSignature = val;
    profilePatch.digitalSignature = val;
  }
  const path = `userProfiles/${uid}`;
  try {
    await updateDoc(doc(db, 'userProfiles', uid), updatePayload);
    currentProfile = { ...currentProfile, ...profilePatch };
    void logAudit(`Perbarui profil mandiri (${cleanName})`, 'Berhasil');
    return currentProfile;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

async function pushLocalDataToCloud(localData: {
  finance?: Record<string, unknown>[];
  budgets?: Record<string, unknown>[];
  proposals?: Record<string, unknown>[];
  settlements?: Record<string, unknown>[];
  rombonganRabs?: Record<string, unknown>[];
  rombonganLpjs?: Record<string, unknown>[];
  parafs?: Record<string, Record<string, SigEntry>>;
}): Promise<{ uploaded: number; skipped: number }> {
  const uid = auth.currentUser?.uid;
  if (!uid || !currentProfile) throw new Error('Belum masuk ke akun Google Cloud.');
  const isAdm = currentProfile.roleFinal === 'Administrator' || isBootstrappedAdminEmail(currentProfile.email);
  if (!isAdm) throw new Error('Migrasi / Restore ke Cloud hanya dapat dilakukan Administrator.');

  let uploaded = 0;
  let skipped = 0;

  for (const raw of (localData.finance || []).slice(0, 120)) {
    try {
      await upsertFinanceRecord(raw);
      uploaded++;
    } catch {
      skipped++;
    }
  }

  for (const raw of (localData.budgets || []).slice(0, 120)) {
    try {
      await upsertBudgetTarget(raw);
      uploaded++;
    } catch {
      skipped++;
    }
  }

  for (const raw of (localData.proposals || []).slice(0, 120)) {
    try {
      await upsertProposal(raw);
      uploaded++;
    } catch {
      skipped++;
    }
  }

  for (const raw of (localData.settlements || []).slice(0, 120)) {
    try {
      await upsertSettlement(raw);
      uploaded++;
    } catch {
      skipped++;
    }
  }

  for (const raw of (localData.rombonganRabs || []).slice(0, 80)) {
    try {
      await upsertRombonganRab(raw);
      uploaded++;
    } catch {
      skipped++;
    }
  }

  for (const raw of (localData.rombonganLpjs || []).slice(0, 80)) {
    try {
      await upsertRombonganLpj(raw);
      uploaded++;
    } catch {
      skipped++;
    }
  }

  for (const [docNo, entryMap] of Object.entries(localData.parafs || {}).slice(0, 60)) {
    try {
      const parafId = sanitizeId(docNo, 'paraf');
      const m = docNo.match(/\/(?:RAB|LPJ)-([A-Z]{3})\//i);
      const codeMap: Record<string, string> = { OPS: 'Operasional', MEM: 'Member', INV: 'Inventaris', MKT: 'Marketing' };
      const docPos = m && codeMap[m[1].toUpperCase()] ? codeMap[m[1].toUpperCase()] : 'ALL';
      const branchMatch = docNo.match(/^KILC\/([^/]+)\//i);
      const rawBr = branchMatch ? branchMatch[1] : 'Bogor';
      const cabang = rawBr.charAt(0).toUpperCase() + rawBr.slice(1).toLowerCase();
      await setDoc(doc(db, 'docParafs', parafId), {
        parafId,
        docNo: clip(docNo, 100),
        docPos,
        Cabang: clip(cabang, 60),
        pic: cleanSigEntry(entryMap.pic),
        kacab: cleanSigEntry(entryMap.kacab),
        bot: cleanSigEntry(entryMap.bot),
        komersil: cleanSigEntry(entryMap.komersil),
        dirut: cleanSigEntry(entryMap.dirut),
        updatedAt: serverTimestamp(),
      });
      uploaded++;
    } catch {
      skipped++;
    }
  }

  await logAudit(`Sinkronisasi ${uploaded} data ke Cloud${skipped ? ` (${skipped} dilewati)` : ''}`, 'Berhasil');
  return { uploaded, skipped };
}

const kilcCloud = {
  isReady: () => authReady,
  getCurrentUser: () => currentAuthUser,
  getCurrentProfile: () => currentProfile,
  isCloudActive: () => Boolean(auth.currentUser && currentProfile && currentProfile.statusAkun === 'Aktif'),
  getBootstrappedAdminEmail: () => BOOTSTRAPPED_ADMIN_EMAIL,
  getConnectionStatus: () => ({ status: connectionStatus, detail: connectionDetail }),
  testConnection,
  getCloudConfigSummary: () => {
    const projectId = String(firebaseConfig.projectId || '');
    const firestoreDatabaseId = String(firebaseConfig.firestoreDatabaseId || '(default)');
    const consoleUrl = projectId
      ? `https://console.firebase.google.com/project/${encodeURIComponent(projectId)}/firestore/databases/${encodeURIComponent(firestoreDatabaseId)}/data`
      : 'https://console.firebase.google.com/';
    return { projectId, firestoreDatabaseId, consoleUrl };
  },
  onAuthChange(cb: (fbUser: FirebaseUser | null, profile: UserProfileRecord | null) => void): Unsubscribe {
    return onAuthStateChanged(auth, async (fbUser) => {
      currentAuthUser = fbUser;
      authReady = true;
      if (!fbUser) {
        currentProfile = null;
        stopRealtimeSync();
        cb(null, null);
        return;
      }
      if (!fbUser.emailVerified) {
        currentProfile = null;
        stopRealtimeSync();
        cb(fbUser, null);
        return;
      }
      try {
        const profile = await ensureUserProfile(fbUser, 'Bogor');
        cb(fbUser, profile);
      } catch (error) {
        console.warn('Profile read deferred:', error);
        cb(fbUser, null);
      }
    });
  },
  async signInWithGoogle(preferredCabang = 'Bogor'): Promise<UserProfileRecord> {
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      currentAuthUser = cred.user;
      authReady = true;
      const profile = await ensureUserProfile(cred.user, preferredCabang);
      if (profile.statusAkun === 'Aktif') {
        void logAudit(`Login Google Cloud (${profile.email})`, 'Berhasil');
      }
      return profile;
    } catch (error) {
      throw new Error(translateFirebaseAuthError(error));
    }
  },
  async signUpWithEmail(input: {
    email: string;
    password: string;
    namaLengkap: string;
    nik: string;
    divisi: string;
    subDivisi?: string;
    cabang: string;
  }): Promise<{ email: string; nik: string }> {
    const cleanEmail = clip(input.email, 160).toLowerCase();
    const cleanName = clip(input.namaLengkap, 120);
    const cleanNik = clip(input.nik, 40).toUpperCase();
    if (!cleanEmail) throw new Error('Email wajib diisi.');
    if (!cleanName) throw new Error('Nama lengkap wajib diisi.');
    try {
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, input.password);
      try {
        await updateProfile(cred.user, { displayName: cleanName });
      } catch {
        // non-fatal
      }
      savePendingRegMeta(cred.user.uid, {
        namaLengkap: cleanName,
        nik: cleanNik,
        divisi: input.divisi,
        subDivisi: input.subDivisi || '',
        cabang: input.cabang,
      });
      await sendEmailVerification(cred.user);
      await signOut(auth);
      currentProfile = null;
      return { email: cleanEmail, nik: cleanNik };
    } catch (error) {
      throw new Error(translateFirebaseAuthError(error));
    }
  },
  async signInWithEmail(
    email: string,
    password: string,
  ): Promise<{ needsVerification: boolean; email: string; profile: UserProfileRecord | null }> {
    const cleanEmail = clip(email, 160).toLowerCase();
    try {
      const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
      await cred.user.reload();
      currentAuthUser = auth.currentUser || cred.user;
      authReady = true;
      if (!currentAuthUser.emailVerified) {
        currentProfile = null;
        return { needsVerification: true, email: cleanEmail, profile: null };
      }
      // Paksa refresh JWT agar klaim email_verified=true langsung terbaca oleh Firestore Rules
      try {
        await currentAuthUser.getIdToken(true);
      } catch {
        // non-fatal
      }
      const profile = await ensureUserProfile(currentAuthUser, 'Bogor');
      if (profile.statusAkun === 'Aktif') {
        void logAudit(`Login Email Cloud (${profile.email})`, 'Berhasil');
      }
      return { needsVerification: false, email: cleanEmail, profile };
    } catch (error) {
      throw new Error(translateFirebaseAuthError(error));
    }
  },
  async resendVerificationEmail(): Promise<void> {
    if (!auth.currentUser) throw new Error('Silakan masukkan email & kata sandi terlebih dahulu.');
    try {
      await sendEmailVerification(auth.currentUser);
    } catch (error) {
      throw new Error(translateFirebaseAuthError(error));
    }
  },
  async signOutCloud(): Promise<void> {
    stopRealtimeSync();
    currentProfile = null;
    await signOut(auth);
  },
  startRealtimeSync,
  stopRealtimeSync,
  upsertFinanceRecord,
  upsertBudgetTarget,
  upsertProposal,
  deleteProposal,
  upsertSettlement,
  deleteSettlement,
  upsertDocParaf,
  saveSetting,
  logAudit,
  pushNotification,
  upsertRombonganRab,
  deleteRombonganRab,
  upsertRombonganLpj,
  deleteRombonganLpj,
  listUserProfiles,
  updateUserProfileRole,
  deleteUserProfile,
  updateMyProfile,
  pushLocalDataToCloud,
};

declare global {
  interface Window {
    KILC_CLOUD?: typeof kilcCloud;
  }
}

if (typeof window !== 'undefined') {
  window.KILC_CLOUD = kilcCloud;
  window.dispatchEvent(new CustomEvent('kilc-cloud-ready'));
}
