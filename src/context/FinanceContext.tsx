import React, { createContext, useContext, useEffect, useState, ReactNode, useMemo, useCallback, useRef } from 'react';
import {
  collection,
  query,
  where,
  onSnapshot,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  writeBatch,
  setDoc,
  getDocs,
  serverTimestamp,
  runTransaction,
} from 'firebase/firestore';
import { db } from '../firebase/config';
import { useAuth } from './AuthContext';
import {
  Salary,
  ExtraIncome,
  Expense,
  CreditCard,
  InstallmentPurchase,
  Category,
  UserSettings,
  MonthFinancialSummary,
  CardLimitSummary,
  ExpenseFilters,
  BackupData,
  CustomPaymentMethod,
  PaymentMethod,
  MonthInstallmentsAndSingleSummary,
  Abatimento,
} from '../types';
import { DEFAULT_CATEGORIES } from '../utils/defaultCategories';
import {
  getCanonicalCardInfo,
  isExpenseMatchingCard,
  isPixExpense,
  isBoletoExpense,
  isDebitExpense,
  isCashExpense,
} from '../utils/cardUtils';
import { handleFirestoreError, OperationType } from '../firebase/errorHandler';
import { getCurrentMonth, getAdjacentMonth } from '../utils/formatters';
import {
  calculateMonthSummary,
  calculateCardLimit,
  generateInstallmentsPlan,
  getEffectiveSalariesForMonth,
  getEffectiveIncomesForMonth,
  getEffectiveAbatimentosForMonth,
  calculateMonthInstallmentsAndSingleSummary,
  isDuplicateExtraIncomeSalary,
  isRecurringSingleOrIndefiniteExpense,
} from '../utils/calculations';
import { ParsedSpreadsheetItem } from '../utils/excelParser';
import {
  CLOUD_RUN_URL,
  syncDataToPostgres,
  deleteEntityFromPostgres,
  loadUserDataFromPostgres,
  saveAbatimentoToPostgres,
  deleteAbatimentoFromPostgres,
  updateExpenseInPostgres,
  updateMultipleExpensesStatusInPostgres,
} from '../services/api';

// Sanitize object before sending to Firestore to avoid 'undefined' field errors
function sanitizeData<T extends Record<string, any>>(data: T): T {
  const clean: any = {};
  Object.entries(data).forEach(([key, val]) => {
    if (val !== undefined) {
      clean[key] = val;
    }
  });
  return clean;
}

function normalizeIsoTimestamp(value: unknown): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') {
    const parsed = new Date(value);
    return isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
  }
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (typeof value === 'number') {
    const parsed = new Date(value);
    return isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
  }
  if (typeof value === 'object') {
    const obj = value as { toDate?: () => Date; seconds?: number; nanoseconds?: number };
    if (typeof obj.toDate === 'function') {
      const d = obj.toDate();
      return d && !isNaN(d.getTime()) ? d.toISOString() : undefined;
    }
    if (typeof obj.seconds === 'number') {
      const ms = obj.seconds * 1000 + Math.floor((obj.nanoseconds || 0) / 1e6);
      const d = new Date(ms);
      return isNaN(d.getTime()) ? undefined : d.toISOString();
    }
  }
  return undefined;
}

function pickEarlierTimestamp(a: unknown, b: unknown): string | undefined {
  const isoA = normalizeIsoTimestamp(a);
  const isoB = normalizeIsoTimestamp(b);
  if (isoA && isoB) {
    return new Date(isoA).getTime() <= new Date(isoB).getTime() ? isoA : isoB;
  }
  return isoA || isoB;
}

function getExpenseLaunchTimestampMs(exp: Expense): number {
  const iso =
    normalizeIsoTimestamp(exp.createdAt) ||
    normalizeIsoTimestamp((exp as unknown as { serverCreatedAt?: unknown }).serverCreatedAt);
  return iso ? new Date(iso).getTime() : 0;
}

interface FinanceContextType {
  selectedMonth: string;
  setSelectedMonth: (month: string) => void;
  goToPreviousMonth: () => void;
  goToNextMonth: () => void;
  goToCurrentMonth: () => void;

  salaries: Salary[];
  effectiveSalariesForMonth: Salary[];
  incomes: ExtraIncome[];
  effectiveIncomesForMonth: ExtraIncome[];
  expenses: Expense[];
  creditCards: CreditCard[];
  paymentMethods: CustomPaymentMethod[];
  installmentPurchases: InstallmentPurchase[];
  categories: Category[];
  settings: UserSettings | null;
  abatimentos: Abatimento[];
  effectiveAbatimentosForMonth: Abatimento[];

  monthSummary: MonthFinancialSummary;
  cardLimitSummaries: CardLimitSummary[];
  monthInstallmentsAndSingleSummary: MonthInstallmentsAndSingleSummary;
  loading: boolean;
  error: string | null;

  // CRUD Operations
  addSalary: (data: Omit<Salary, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => Promise<string>;
  updateSalary: (id: string, data: Partial<Salary>) => Promise<void>;
  deleteSalary: (id: string) => Promise<void>;
  toggleSalaryStatus: (id: string, currentStatus: 'RECEIVED' | 'PENDING') => Promise<void>;
  setDefaultSalary: (data: {
    amount: number;
    payDay?: number;
    description?: string;
    status?: 'RECEIVED' | 'PENDING';
    active?: boolean;
  }) => Promise<void>;

  addIncome: (data: Omit<ExtraIncome, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => Promise<string>;
  updateIncome: (id: string, data: Partial<ExtraIncome>) => Promise<void>;
  deleteIncome: (id: string) => Promise<void>;
  toggleIncomeStatus: (id: string, currentStatus: 'RECEIVED' | 'PENDING') => Promise<void>;

  // Abatimentos / Adiantamentos de Pagamento
  addAbatimento: (data: Omit<Abatimento, 'id' | 'createdAt' | 'updatedAt'>) => Promise<string>;
  deleteAbatimento: (id: string) => Promise<void>;

  addExpense: (data: Omit<Expense, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => Promise<string>;
  updateExpense: (id: string, data: Partial<Expense>, updateAllInstallments?: boolean) => Promise<void>;
  deleteExpense: (id: string, options?: { deleteFutureInstallments?: boolean; deleteAllInstallments?: boolean }) => Promise<void>;
  deleteMultipleExpenses: (
    expenseIds: string[],
    deleteAllLinkedInstallments?: boolean
  ) => Promise<{ deletedExpensesCount: number; deletedInstallmentsCount: number }>;
  updateMultipleExpensesStatus: (
    expenseIds: string[],
    targetStatus: 'PAGA' | 'PENDENTE'
  ) => Promise<void>;
  toggleExpenseStatus: (id: string, currentStatus: 'PAGA' | 'PENDENTE') => Promise<void>;

  addCreditCard: (data: Omit<CreditCard, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => Promise<string>;
  updateCreditCard: (id: string, data: Partial<CreditCard>) => Promise<void>;
  deleteCreditCard: (id: string) => Promise<void>;

  // Payment Methods (Outros Tipos) CRUD
  addPaymentMethod: (data: Omit<CustomPaymentMethod, 'id' | 'userId' | 'createdAt' | 'updatedAt'>) => Promise<string>;
  updatePaymentMethod: (id: string, data: Partial<CustomPaymentMethod>) => Promise<void>;
  deletePaymentMethod: (id: string) => Promise<void>;

  // Batch Status Operations
  markAllCardExpensesStatus: (
    cardCanonicalId: string,
    cardCanonicalName: string,
    targetStatus: 'PAGA' | 'PENDENTE',
    month: string
  ) => Promise<void>;
  markAllMethodExpensesStatus: (
    method: PaymentMethod | string,
    targetStatus: 'PAGA' | 'PENDENTE',
    month: string
  ) => Promise<void>;

  createInstallmentPurchase: (
    purchaseData: {
      title: string;
      totalAmount: number;
      installmentCount: number;
      startMonth: string;
      cardId: string;
      cardName?: string;
      categoryId: string;
      categoryName: string;
      defaultDay?: number;
      isIndefinite?: boolean;
      monthlyAmount?: number;
    }
  ) => Promise<string>;
  extendIndefinitePurchase: (
    purchaseId: string,
    additionalMonths: 3 | 6,
    newMonthlyAmount?: number
  ) => Promise<void>;
  deleteInstallmentPurchase: (purchaseId: string, deleteOnlyExpenseId?: string) => Promise<void>;
  interruptInstallmentPurchase: (purchaseId: string, stopFromMonth?: string) => Promise<void>;

  addCategory: (data: Omit<Category, 'id' | 'userId'>) => Promise<string>;
  deleteCategory: (id: string) => Promise<void>;

  updateSettings: (data: Partial<UserSettings>) => Promise<void>;

  filters: ExpenseFilters;
  setFilters: React.Dispatch<React.SetStateAction<ExpenseFilters>>;
  resetFilters: () => void;
  filteredExpenses: Expense[];

  exportBackupData: () => BackupData;
  importBackupData: (data: BackupData) => Promise<{ success: boolean; message: string; count: number }>;
  importSpreadsheetData: (items: ParsedSpreadsheetItem[]) => Promise<{
    success: boolean;
    expensesCount: number;
    installmentsCount: number;
    incomesCount: number;
    salariesCount: number;
    totalCreated: number;
    message: string;
  }>;
  loadSampleDemoData: () => Promise<void>;
  seedDemoData: () => Promise<void>;
  deleteAllDemoData: () => Promise<{ success: boolean; count: number; message: string }>;
  refreshDataFromPostgres?: () => Promise<void>;
}

export const DEFAULT_PAYMENT_METHODS: Omit<CustomPaymentMethod, 'userId'>[] = [
  {
    id: 'default-pm-pix',
    name: 'Pix',
    type: 'PIX',
    details: 'Chave Pix Instantâneo',
    color: '#0D9488',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'default-pm-boleto',
    name: 'Boleto Bancário',
    type: 'BOLETO',
    details: 'Código de barras / DDA',
    color: '#D97706',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'default-pm-debito',
    name: 'Cartão de Débito',
    type: 'CARTAO_DEBITO',
    details: 'Débito em conta corrente',
    color: '#2563EB',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'default-pm-dinheiro',
    name: 'Dinheiro em Espécie',
    type: 'DINHEIRO',
    details: 'Carteira Física / Dinheiro Vivo',
    color: '#059669',
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

const defaultFilters: ExpenseFilters = {
  searchQuery: '',
  referenceMonth: 'SELECTED',
  year: 'ALL',
  categoryId: 'ALL',
  paymentMethod: 'ALL',
  cardId: 'ALL',
  status: 'ALL',
  installmentType: 'ALL',
};

const FinanceContext = createContext<FinanceContextType | undefined>(undefined);

const getSafeUserToken = async (user: any): Promise<string | undefined> => {
  try {
    if (user && typeof user.getIdToken === 'function') {
      return await user.getIdToken();
    }
  } catch {}
  return undefined;
};

export const FinanceProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { currentUser, isDemoUser, isDataEntryBlocked } = useAuth();
  const [selectedMonth, setSelectedMonth] = useState<string>(getCurrentMonth());

  const [salaries, setSalaries] = useState<Salary[]>([]);
  const [incomes, setIncomes] = useState<ExtraIncome[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [creditCards, setCreditCards] = useState<CreditCard[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<CustomPaymentMethod[]>([]);
  const [installmentPurchases, setInstallmentPurchases] = useState<InstallmentPurchase[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [abatimentos, setAbatimentos] = useState<Abatimento[]>([]);

  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<ExpenseFilters>(defaultFilters);
  const isRefreshingFromPgRef = useRef<boolean>(false);
  const isSyncingToPgRef = useRef<boolean>(false);
  const syncTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeDeleteCountRef = useRef<number>(0);
  const firestoreTombstoneCleanedRef = useRef<Set<string>>(new Set<string>());
  const deletedRecordIdsRef = useRef<Set<string>>(
    (() => {
      const set = new Set<string>();
      try {
        localStorage.removeItem('meu_controle_deleted_record_ids');
        const raw = localStorage.getItem('mcf_deleted_tombstones_v1');
        if (raw) {
          const parsed = JSON.parse(raw) as Record<string, number>;
          const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
          Object.entries(parsed).forEach(([id, ts]) => {
            if (typeof ts === 'number' && ts >= cutoff) {
              set.add(id);
            }
          });
        }
      } catch {}
      return set;
    })()
  );
  const recentStatusUpdatesRef = useRef<Map<string, { status: 'PAGA' | 'PENDENTE'; timestamp: number }>>(new Map());

  const getEffectiveDatabaseUserId = useCallback((): string => {
    if (!currentUser) return 'osaiasbrito@gmail.com';
    const isOsaias =
      currentUser.email?.toLowerCase().includes('osaias') ||
      currentUser.uid?.toLowerCase().includes('osaias');
    return isOsaias ? 'osaiasbrito@gmail.com' : (currentUser.uid || 'osaiasbrito@gmail.com');
  }, [currentUser]);

  const registerDeletedIds = useCallback((ids: string[]) => {
    if (syncTimeoutRef.current) {
      clearTimeout(syncTimeoutRef.current);
      syncTimeoutRef.current = null;
    }

    const newlyAdded: string[] = [];
    const addId = (val: string) => {
      if (!val) return;
      if (!deletedRecordIdsRef.current.has(val)) {
        deletedRecordIdsRef.current.add(val);
        newlyAdded.push(val);
      }
    };

    ids.forEach((id) => {
      if (!id) return;
      addId(id);
      let stripped = id;
      while (
        stripped.startsWith('log_') ||
        stripped.startsWith('log-') ||
        stripped.startsWith('extra_') ||
        stripped.startsWith('sessao_')
      ) {
        const next = stripped.replace(/^(log_|log-|extra_|sessao_)/, '');
        if (next === stripped) break;
        stripped = next;
        addId(stripped);
      }
      addId(`log_${id}`);
      addId(`log-${id}`);
      addId(`extra_${id}`);
      addId(`sessao_${id}`);
      addId(`log_${stripped}`);
      addId(`log-${stripped}`);
      addId(`log_log-${stripped}`);
      addId(`extra_${stripped}`);
      addId(`sessao_${stripped}`);
    });

    if (newlyAdded.length > 0) {
      try {
        const raw = localStorage.getItem('mcf_deleted_tombstones_v1');
        const map: Record<string, number> = raw ? JSON.parse(raw) : {};
        const now = Date.now();
        const cutoff = now - 30 * 24 * 60 * 60 * 1000;
        Object.keys(map).forEach((k) => {
          if (typeof map[k] !== 'number' || map[k] < cutoff) {
            delete map[k];
          }
        });
        newlyAdded.forEach((id) => {
          map[id] = now;
        });
        const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 600);
        localStorage.setItem('mcf_deleted_tombstones_v1', JSON.stringify(Object.fromEntries(entries)));
      } catch {}
    }
  }, []);

  // Month navigation
  const goToPreviousMonth = useCallback(() => {
    setSelectedMonth((prev) => getAdjacentMonth(prev, -1));
  }, []);

  const goToNextMonth = useCallback(() => {
    setSelectedMonth((prev) => getAdjacentMonth(prev, 1));
  }, []);

  const goToCurrentMonth = useCallback(() => {
    setSelectedMonth(getCurrentMonth());
  }, []);

  const resetFilters = useCallback(() => {
    setFilters(defaultFilters);
  }, []);

  // Limpeza preventiva de quaisquer flags ou dados de demonstração no localStorage
  useEffect(() => {
    try {
      localStorage.removeItem('mcf_is_demo');
      localStorage.removeItem('mcf_demo_seeded');
      localStorage.removeItem('mcf_demo_data');
    } catch {
      // ignore
    }
  }, []);

  // Geração de dados de demonstração desativada: o sistema opera exclusivamente com dados reais do banco
  const seedDemoData = useCallback((_uid?: string) => {
    console.info('Geração de dados fictícios desativada. Mantendo exclusivamente os dados reais do banco de dados.');
  }, []);

  // Sync Firestore and Cloud SQL when user changes
  useEffect(() => {
    if (!currentUser) {
      setSalaries([]);
      setIncomes([]);
      setExpenses([]);
      setCreditCards([]);
      setPaymentMethods([]);
      setInstallmentPurchases([]);
      setCategories(DEFAULT_CATEGORIES.map((c, i) => ({ id: `default-cat-${i}`, ...c })));
      setSettings(null);
      setAbatimentos([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    const uid = currentUser.uid;

    const isOsaias =
      currentUser.email?.toLowerCase() === 'osaiasbrito@gmail.com' ||
      currentUser.uid?.toLowerCase().includes('osaias');

    const allowedUserIds = Array.from(
      new Set(
        [
          currentUser.uid,
          currentUser.email,
          ...(isOsaias ? ['osaiasbrito@gmail.com', 'super_admin_osaiasbrito'] : []),
        ].filter(Boolean)
      )
    ) as string[];

    // Subscriptions com suporte a múltiplos identificadores de usuário
    const salariesQuery = query(collection(db, 'salaries'), where('userId', 'in', allowedUserIds));
    const incomesQuery = query(collection(db, 'incomes'), where('userId', 'in', allowedUserIds));
    const expensesQuery = query(collection(db, 'expenses'), where('userId', 'in', allowedUserIds));
    const cardsQuery = query(collection(db, 'creditCards'), where('userId', 'in', allowedUserIds));
    const paymentMethodsQuery = query(collection(db, 'paymentMethods'), where('userId', 'in', [...allowedUserIds, 'default']));
    const installmentsQuery = query(collection(db, 'installmentPurchases'), where('userId', 'in', allowedUserIds));
    const categoriesQuery = query(collection(db, 'categories'), where('userId', 'in', [...allowedUserIds, 'system']));
    const abatimentosQuery = query(collection(db, 'abatimentos'), where('userId', 'in', allowedUserIds));
    const settingsDocRef = doc(db, 'userSettings', uid);

    const unsubSalaries = onSnapshot(
      salariesQuery,
      (snapshot) => {
        const list: Salary[] = [];
        snapshot.forEach((docSnap) => list.push({ id: docSnap.id, ...(docSnap.data() as any) }));
        setSalaries((prev) => {
          const map = new Map<string, Salary>();
          // Preserva itens carregados do PostgreSQL que não foram excluídos
          prev.forEach((s) => {
            if (!deletedRecordIdsRef.current.has(s.id)) map.set(s.id, s);
          });
          list.forEach((s) => {
            if (!deletedRecordIdsRef.current.has(s.id)) map.set(s.id, s);
          });
          return Array.from(map.values());
        });
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'salaries')
    );

    const unsubIncomes = onSnapshot(
      incomesQuery,
      (snapshot) => {
        const list: ExtraIncome[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as any;
          const refMonth = data.referenceMonth || (data.date ? data.date.substring(0, 7) : '');
          list.push({ id: docSnap.id, ...data, referenceMonth: refMonth });
        });

        // Auto-heal any vacation/ferias registered at the end of August for the upcoming September cycle
        list.forEach(async (item) => {
          const isFerias =
            item.description?.toLowerCase().includes('férias') ||
            item.description?.toLowerCase().includes('ferias') ||
            item.description?.toLowerCase().includes('terço');
          if (isFerias && item.referenceMonth === '2026-08' && item.date?.startsWith('2026-08')) {
            try {
              await updateDoc(doc(db, 'incomes', item.id), {
                referenceMonth: '2026-09',
                date: '2026-09-01',
                origin: item.origin || '1/3 de Férias',
                updatedAt: new Date().toISOString(),
              });
            } catch {
              // Ignore silent update errors
            }
          }
        });

        setIncomes((prev) => {
          const map = new Map<string, ExtraIncome>();
          // Preserva itens do PostgreSQL / receitas extras não excluídas
          prev.forEach((item) => {
            if (!deletedRecordIdsRef.current.has(item.id)) map.set(item.id, item);
          });
          list.forEach((item) => {
            if (!deletedRecordIdsRef.current.has(item.id)) map.set(item.id, item);
          });
          return Array.from(map.values());
        });
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'incomes')
    );

    const unsubExpenses = onSnapshot(
      expensesQuery,
      (snapshot) => {
        const list: Expense[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as any;
          const refMonth = data.referenceMonth || (data.date ? data.date.substring(0, 7) : '');
          const normalizedCreatedAt =
            normalizeIsoTimestamp(data.createdAt) || normalizeIsoTimestamp(data.serverCreatedAt);
          const normalizedUpdatedAt =
            normalizeIsoTimestamp(data.updatedAt) || normalizeIsoTimestamp(data.serverUpdatedAt);
          list.push({
            id: docSnap.id,
            ...data,
            cardId: data.cardId || data.creditCardId || undefined,
            cardName: data.cardName || data.creditCardName || undefined,
            referenceMonth: refMonth,
            ...(normalizedCreatedAt ? { createdAt: normalizedCreatedAt } : {}),
            ...(normalizedUpdatedAt ? { updatedAt: normalizedUpdatedAt } : {}),
          });
        });
        setExpenses((prev) => {
          const map = new Map<string, Expense>();
          prev.forEach((e) => {
            if (!deletedRecordIdsRef.current.has(e.id)) map.set(e.id, e);
          });
          list.forEach((e) => {
            if (deletedRecordIdsRef.current.has(e.id)) {
              if (!firestoreTombstoneCleanedRef.current.has(`expenses:${e.id}`)) {
                firestoreTombstoneCleanedRef.current.add(`expenses:${e.id}`);
                deleteDoc(doc(db, 'expenses', e.id)).catch(() => {});
              }
              return;
            }
            const existing = map.get(e.id);
            const recentStatus = recentStatusUpdatesRef.current.get(e.id);
            const hasRecentStatus = Boolean(
              recentStatus && Date.now() - recentStatus.timestamp < 15 * 60 * 1000
            );
            const existingTime = existing?.updatedAt ? new Date(existing.updatedAt).getTime() : 0;
            const incomingTime = e.updatedAt ? new Date(e.updatedAt).getTime() : 0;
            const preservedCreatedAt =
              pickEarlierTimestamp(existing?.createdAt, e.createdAt) || e.createdAt || existing?.createdAt || '';

            if (existing && existingTime > incomingTime + 1000) {
              // Preserva atualização local mais recente contra snapshot atrasado/em cache
              return;
            }

            if (hasRecentStatus && recentStatus) {
              map.set(e.id, { ...e, createdAt: preservedCreatedAt, status: recentStatus.status });
            } else {
              map.set(e.id, { ...e, createdAt: preservedCreatedAt });
            }
          });
          return Array.from(map.values());
        });
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'expenses')
    );

    const unsubCards = onSnapshot(
      cardsQuery,
      (snapshot) => {
        const list: CreditCard[] = [];
        snapshot.forEach((docSnap) => list.push({ id: docSnap.id, ...(docSnap.data() as any) }));
        setCreditCards(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'creditCards')
    );

    const unsubPaymentMethods = onSnapshot(
      paymentMethodsQuery,
      (snapshot) => {
        const list: CustomPaymentMethod[] = [];
        snapshot.forEach((docSnap) => list.push({ id: docSnap.id, ...(docSnap.data() as any) }));
        if (list.length === 0) {
          const defaults: CustomPaymentMethod[] = DEFAULT_PAYMENT_METHODS.map((pm) => ({
            ...pm,
            userId: uid,
          }));
          setPaymentMethods(defaults);
        } else {
          setPaymentMethods(list);
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'paymentMethods')
    );

    const unsubInstallments = onSnapshot(
      installmentsQuery,
      (snapshot) => {
        const list: InstallmentPurchase[] = [];
        snapshot.forEach((docSnap) => list.push({ id: docSnap.id, ...(docSnap.data() as any) }));
        setInstallmentPurchases((prev) => {
          const map = new Map<string, InstallmentPurchase>();
          prev.forEach((p) => {
            if (!deletedRecordIdsRef.current.has(p.id)) map.set(p.id, p);
          });
          list.forEach((p) => {
            if (!deletedRecordIdsRef.current.has(p.id)) map.set(p.id, p);
          });
          return Array.from(map.values());
        });
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'installmentPurchases')
    );

    const unsubCategories = onSnapshot(
      categoriesQuery,
      (snapshot) => {
        const list: Category[] = [];
        snapshot.forEach((docSnap) => list.push({ id: docSnap.id, ...(docSnap.data() as any) }));

        // Merge with default system categories if empty
        if (list.length === 0) {
          const defaults = DEFAULT_CATEGORIES.map((c, i) => ({ id: `default-cat-${i}`, ...c }));
          setCategories(defaults);
        } else {
          setCategories(list);
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'categories')
    );

    const unsubAbatimentos = onSnapshot(
      abatimentosQuery,
      (snapshot) => {
        const list: Abatimento[] = [];
        snapshot.forEach((docSnap) => list.push({ id: docSnap.id, ...(docSnap.data() as any) }));
        setAbatimentos((prev) => {
          const map = new Map<string, Abatimento>();
          prev.forEach((a) => {
            if (!deletedRecordIdsRef.current.has(a.id)) map.set(a.id, a);
          });
          list.forEach((a) => {
            if (!deletedRecordIdsRef.current.has(a.id)) map.set(a.id, a);
          });
          return Array.from(map.values());
        });
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'abatimentos')
    );

    const unsubSettings = onSnapshot(
      settingsDocRef,
      (docSnap) => {
        if (docSnap.exists()) {
          setSettings(docSnap.data() as UserSettings);
        } else {
          const initialSettings: UserSettings = {
            userId: uid,
            theme: 'light',
            currency: 'BRL',
            alertThresholdPercentage: 80,
            emailNotifications: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          setDoc(settingsDocRef, initialSettings).catch((err) =>
            handleFirestoreError(err, OperationType.WRITE, `userSettings/${uid}`)
          );
          setSettings(initialSettings);
        }
        setLoading(false);
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, `userSettings/${uid}`);
        setLoading(false);
      }
    );

    return () => {
      unsubSalaries();
      unsubIncomes();
      unsubExpenses();
      unsubCards();
      unsubPaymentMethods();
      unsubInstallments();
      unsubCategories();
      unsubAbatimentos();
      unsubSettings();
    };
  }, [currentUser, isDemoUser, seedDemoData]);

  // Synchronize financial data to PostgreSQL database in background
  useEffect(() => {
    if (!currentUser || isDemoUser || loading) return;
    if (isRefreshingFromPgRef.current || isSyncingToPgRef.current || activeDeleteCountRef.current > 0) return;

    if (syncTimeoutRef.current) {
      clearTimeout(syncTimeoutRef.current);
    }

    syncTimeoutRef.current = setTimeout(async () => {
      if (isRefreshingFromPgRef.current || isSyncingToPgRef.current || activeDeleteCountRef.current > 0) return;
      isSyncingToPgRef.current = true;
      try {
        const token = await getSafeUserToken(currentUser);

        const isOsaias =
          currentUser.email?.toLowerCase() === 'osaiasbrito@gmail.com' ||
          currentUser.uid?.toLowerCase().includes('osaias');
        const effectiveUserId = isOsaias ? 'osaiasbrito@gmail.com' : currentUser.uid;
        const notDeleted = (id?: string) => Boolean(id && !deletedRecordIdsRef.current.has(id));

        await syncDataToPostgres({
          userId: effectiveUserId,
          salaries: salaries.filter((s) => !s.id.startsWith('demo') && notDeleted(s.id)),
          incomes: incomes.filter((i) => !i.id.startsWith('demo') && notDeleted(i.id)),
          expenses: expenses.filter((e) => !e.id.startsWith('demo') && e.id !== 'exp-1' && notDeleted(e.id)),
          creditCards: creditCards.filter((c) => !c.id.startsWith('demo') && notDeleted(c.id)),
          paymentMethods: paymentMethods.filter((p) => !p.id.startsWith('demo') && notDeleted(p.id)),
          installmentPurchases: installmentPurchases.filter((p) => !p.id.startsWith('demo') && notDeleted(p.id)),
          abatimentos: abatimentos.filter((a) => !a.id.startsWith('demo') && notDeleted(a.id)),
          categories: categories.filter((c) => notDeleted(c.id)),
          settings,
        }, token);
      } catch (err) {
        console.warn('Aviso na sincronização em segundo plano com PostgreSQL:', err);
      } finally {
        isSyncingToPgRef.current = false;
      }
    }, 4000);

    return () => {
      if (syncTimeoutRef.current) {
        clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = null;
      }
    };
  }, [
    currentUser,
    isDemoUser,
    loading,
    salaries,
    incomes,
    expenses,
    creditCards,
    paymentMethods,
    installmentPurchases,
    abatimentos,
    categories,
    settings,
  ]);

  // Sincronização e merge de dados do PostgreSQL
  const refreshDataFromPostgres = useCallback(async () => {
    if (!currentUser || isDemoUser || activeDeleteCountRef.current > 0) return;
    isRefreshingFromPgRef.current = true;
    try {
      const token = await getSafeUserToken(currentUser);

      const isOsaias =
        currentUser.email?.toLowerCase() === 'osaiasbrito@gmail.com' ||
        currentUser.uid?.toLowerCase().includes('osaias');
      const targetUserId = isOsaias ? 'osaiasbrito@gmail.com' : (currentUser.uid || 'osaiasbrito@gmail.com');

      const pgData = await loadUserDataFromPostgres(targetUserId, token, currentUser.email || undefined);
      if (!pgData) return;

      // 0. Aplicar tombstones (exclusões permanentes do PostgreSQL) para limpar Firestore e estado local
      if (Array.isArray(pgData.deletedRecords) && pgData.deletedRecords.length > 0) {
        const deletedIdsAll = pgData.deletedRecords.map((r: any) => String(r.recordId || '')).filter(Boolean);
        if (deletedIdsAll.length > 0) {
          registerDeletedIds(deletedIdsAll);
          const deletedIdSet = new Set<string>(deletedIdsAll);
          setExpenses((prev) => {
            const next = prev.filter((e) => !deletedIdSet.has(e.id));
            return next.length !== prev.length ? next : prev;
          });
          setInstallmentPurchases((prev) => {
            const next = prev.filter((p) => !deletedIdSet.has(p.id));
            return next.length !== prev.length ? next : prev;
          });
          setSalaries((prev) => {
            const next = prev.filter((s) => !deletedIdSet.has(s.id));
            return next.length !== prev.length ? next : prev;
          });
          setIncomes((prev) => {
            const next = prev.filter((i) => !deletedIdSet.has(i.id));
            return next.length !== prev.length ? next : prev;
          });
          setAbatimentos((prev) => {
            const next = prev.filter((a) => !deletedIdSet.has(a.id));
            return next.length !== prev.length ? next : prev;
          });

          const tableToFirestoreCollection: Record<string, string> = {
            expenses: 'expenses',
            installment_purchases: 'installmentPurchases',
            salaries: 'salaries',
            incomes: 'incomes',
            abatimentos: 'abatimentos',
            credit_cards: 'creditCards',
            payment_methods: 'paymentMethods',
            categories: 'categories',
            budgets: 'budgets',
          };
          pgData.deletedRecords.forEach((rec: any) => {
            const col = tableToFirestoreCollection[rec.tableName];
            const recId = rec.recordId;
            if (col && recId) {
              const cleanKey = `${col}:${recId}`;
              if (!firestoreTombstoneCleanedRef.current.has(cleanKey)) {
                firestoreTombstoneCleanedRef.current.add(cleanKey);
                deleteDoc(doc(db, col, String(recId))).catch(() => {});
              }
            }
          });
        }
      }

      // 1. Mesclar Incomes do PostgreSQL
      if (Array.isArray(pgData.incomes) && pgData.incomes.length > 0) {
        setIncomes((prev) => {
          const map = new Map<string, ExtraIncome>();
          prev
            .filter((i) => !i.id.startsWith('demo') && !deletedRecordIdsRef.current.has(i.id))
            .forEach((item) => map.set(item.id, item));
          let hasNew = false;
          pgData.incomes.forEach((pgInc: any) => {
            if (deletedRecordIdsRef.current.has(pgInc.id)) return;
            const formatted: ExtraIncome = {
              id: pgInc.id,
              userId: currentUser.uid || pgInc.userId || 'osaiasbrito@gmail.com',
              description: pgInc.description,
              amount: Number(pgInc.amount),
              referenceMonth: pgInc.referenceMonth || (pgInc.date ? pgInc.date.substring(0, 7) : ''),
              date: pgInc.date,
              origin: pgInc.source || 'Serviço',
              status: pgInc.status === 'PENDING' ? 'PENDING' : 'RECEIVED',
              notes: pgInc.notes || '',
              createdAt: pgInc.createdAt || new Date().toISOString(),
              updatedAt: pgInc.updatedAt || new Date().toISOString(),
            };

            if (!map.has(pgInc.id)) {
              map.set(pgInc.id, formatted);
              hasNew = true;
              // Salva transparentemente no Firestore Web SDK com a autenticação ativa do usuário
              if (currentUser?.uid && !isDemoUser) {
                setDoc(doc(db, 'incomes', formatted.id), sanitizeData(formatted), { merge: true }).catch(() => {});
              }
            }
          });
          return hasNew ? Array.from(map.values()) : prev;
        });
      }

      // 2. Mesclar Salaries do PostgreSQL
      if (Array.isArray(pgData.salaries) && pgData.salaries.length > 0) {
        setSalaries((prev) => {
          const map = new Map<string, Salary>();
          prev
            .filter((s) => !s.id.startsWith('demo') && !deletedRecordIdsRef.current.has(s.id))
            .forEach((item) => map.set(item.id, item));
          let hasNew = false;
          pgData.salaries.forEach((pgSal: any) => {
            if (deletedRecordIdsRef.current.has(pgSal.id)) return;
            const formatted: Salary = {
              id: pgSal.id,
              userId: currentUser.uid || pgSal.userId || 'osaiasbrito@gmail.com',
              amount: Number(pgSal.amount),
              referenceMonth: pgSal.referenceMonth,
              description: pgSal.description,
              payDate: pgSal.payDate || `${pgSal.referenceMonth || '2026-09'}-05`,
              status: pgSal.status === 'PENDING' ? 'PENDING' : 'RECEIVED',
              createdAt: pgSal.createdAt || new Date().toISOString(),
              updatedAt: pgSal.updatedAt || new Date().toISOString(),
            };

            if (!map.has(pgSal.id)) {
              map.set(pgSal.id, formatted);
              hasNew = true;
              // Salva transparentemente no Firestore Web SDK com a autenticação ativa do usuário
              if (currentUser?.uid && !isDemoUser) {
                setDoc(doc(db, 'salaries', formatted.id), sanitizeData(formatted), { merge: true }).catch(() => {});
              }
            }
          });
          return hasNew ? Array.from(map.values()) : prev;
        });
      }

      // 3. Mesclar Credit Cards do PostgreSQL
      if (Array.isArray(pgData.creditCards) && pgData.creditCards.length > 0) {
        setCreditCards((prev) => {
          const map = new Map<string, CreditCard>();
          prev.filter((c) => !c.id.startsWith('demo')).forEach((c) => map.set(c.id, c));
          let hasNew = false;
          pgData.creditCards.forEach((pgCard: any) => {
            const formatted: CreditCard = {
              id: pgCard.id,
              userId: currentUser.uid || pgCard.userId || 'osaiasbrito@gmail.com',
              name: pgCard.name,
              bank: pgCard.bank || 'Crédito',
              totalLimit: Number(pgCard.totalLimit) || 0,
              closingDay: Number(pgCard.closingDay) || 1,
              dueDay: Number(pgCard.dueDay) || 10,
              color: pgCard.color || '#8B5CF6',
              isActive: pgCard.isActive !== false,
              createdAt: pgCard.createdAt || new Date().toISOString(),
              updatedAt: pgCard.updatedAt || new Date().toISOString(),
            };
            if (!map.has(pgCard.id)) {
              map.set(pgCard.id, formatted);
              hasNew = true;
            }
          });
          return hasNew ? Array.from(map.values()) : prev;
        });
      }

      // 4. Mesclar Installment Purchases do PostgreSQL
      if (Array.isArray(pgData.installmentPurchases) && pgData.installmentPurchases.length > 0) {
        setInstallmentPurchases((prev) => {
          const map = new Map<string, InstallmentPurchase>();
          prev.filter((p) => !p.id.startsWith('demo')).forEach((p) => map.set(p.id, p));
          let hasNew = false;
          pgData.installmentPurchases.forEach((pgInst: any) => {
            if (deletedRecordIdsRef.current.has(pgInst.id)) return;
            const formatted: InstallmentPurchase = {
              id: pgInst.id,
              userId: currentUser.uid || pgInst.userId || 'osaiasbrito@gmail.com',
              title: pgInst.title,
              totalAmount: Number(pgInst.totalAmount) || 0,
              installmentCount: Number(pgInst.installmentCount) || 1,
              monthlyAmount: pgInst.monthlyAmount ? Number(pgInst.monthlyAmount) : undefined,
              isIndefinite: Boolean(pgInst.isIndefinite),
              isInterrupted: Boolean(pgInst.isInterrupted),
              startMonth: pgInst.startMonth || '2026-09',
              cardId: pgInst.cardId || '',
              cardName: pgInst.cardName || '',
              categoryId: pgInst.categoryId || 'Geral',
              categoryName: pgInst.categoryName || 'Geral',
              status: pgInst.status || 'ACTIVE',
              createdAt: pgInst.createdAt || new Date().toISOString(),
              updatedAt: pgInst.updatedAt || new Date().toISOString(),
            };
            if (!map.has(pgInst.id)) {
              map.set(pgInst.id, formatted);
              hasNew = true;
              if (currentUser?.uid && !isDemoUser) {
                setDoc(doc(db, 'installmentPurchases', formatted.id), sanitizeData(formatted), { merge: true }).catch(() => {});
              }
            }
          });
          return hasNew ? Array.from(map.values()) : prev;
        });
      }

      // 5. Mesclar Expenses do PostgreSQL (incluindo parcelas Shopee e compras com cartões)
      if (Array.isArray(pgData.expenses) && pgData.expenses.length > 0) {
        setExpenses((prev) => {
          const map = new Map<string, Expense>();
          prev
            .filter((e) => !e.id.startsWith('demo') && e.id !== 'exp-1' && !deletedRecordIdsRef.current.has(e.id))
            .forEach((e) => map.set(e.id, e));
          let hasChange = false;
          pgData.expenses.forEach((pgExp: any) => {
            if (deletedRecordIdsRef.current.has(pgExp.id)) return;
            const refMonth = pgExp.referenceMonth || (pgExp.date ? pgExp.date.substring(0, 7) : '');
            const cardId = pgExp.cardId || pgExp.creditCardId || undefined;
            const cardName = pgExp.cardName || pgExp.creditCardName || undefined;

            const formatted: Expense = {
              id: pgExp.id,
              userId: currentUser.uid || pgExp.userId || 'osaiasbrito@gmail.com',
              description: pgExp.description,
              amount: Number(pgExp.amount) || 0,
              categoryId: pgExp.categoryId || 'Geral',
              categoryName: pgExp.categoryName || 'Geral',
              paymentMethod: pgExp.paymentMethod || 'CARTAO_CREDITO',
              paymentMethodId: pgExp.paymentMethodId || undefined,
              paymentMethodName: pgExp.paymentMethodName || undefined,
              cardId,
              cardName,
              date: pgExp.date || `${refMonth}-01`,
              referenceMonth: refMonth,
              status: pgExp.status || 'PENDENTE',
              isRecurring: Boolean(pgExp.isRecurring),
              recurringExpenseId: pgExp.recurringExpenseId || undefined,
              isInstallment: Boolean(pgExp.isInstallment),
              isIndefinite: Boolean(pgExp.isIndefinite),
              installmentNumber: pgExp.installmentNumber ? Number(pgExp.installmentNumber) : undefined,
              totalInstallments: pgExp.totalInstallments ? Number(pgExp.totalInstallments) : undefined,
              installmentPurchaseId: pgExp.installmentPurchaseId || undefined,
              notes: pgExp.notes || '',
              invoiceMonth: pgExp.invoiceMonth || undefined,
              createdAt: normalizeIsoTimestamp(pgExp.createdAt) || new Date().toISOString(),
              updatedAt: normalizeIsoTimestamp(pgExp.updatedAt) || new Date().toISOString(),
            };

            const existing = map.get(pgExp.id);
            if (!existing) {
              const recentStatus = recentStatusUpdatesRef.current.get(pgExp.id);
              const hasRecentStatus = Boolean(
                recentStatus && Date.now() - recentStatus.timestamp < 15 * 60 * 1000
              );
              const finalFormatted = hasRecentStatus && recentStatus
                ? { ...formatted, status: recentStatus.status }
                : formatted;
              map.set(pgExp.id, finalFormatted);
              hasChange = true;
              if (currentUser?.uid && !isDemoUser) {
                setDoc(doc(db, 'expenses', finalFormatted.id), sanitizeData(finalFormatted), { merge: true }).catch(() => {});
              }
            } else {
              const existingTime = new Date(existing.updatedAt || 0).getTime();
              const pgTime = new Date(pgExp.updatedAt || 0).getTime();
              const recentStatus = recentStatusUpdatesRef.current.get(pgExp.id);
              const hasRecentStatus = Boolean(
                recentStatus && Date.now() - recentStatus.timestamp < 15 * 60 * 1000
              );
              // Se houver alteração recente na sessão OU se o registro Firestore/local for mais novo, preservar local!
              const pgIsStrictlyNewer = !hasRecentStatus && pgTime > existingTime + 1000;
              const useLocal = hasRecentStatus || !pgIsStrictlyNewer;
              const base = useLocal ? formatted : existing;
              const override = useLocal ? existing : formatted;

              const rawCard = override.cardName || base.cardName || formatted.cardName;
              const rawCardId = override.cardId || base.cardId || formatted.cardId;
              const cardUpper = (rawCard || '').trim().toUpperCase();
              const cardIdLower = (rawCardId ? String(rawCardId) : '').toLowerCase();
              const hasRealCard = (rawCard && !['PIX', 'BOLETO', 'OUTRO', 'OUTROS'].includes(cardUpper)) ||
                                  (rawCardId && rawCardId !== 'other-method' && !cardIdLower.includes('pix') && !cardIdLower.includes('boleto'));

              const isExplicitCard = override.paymentMethod === 'CARTAO_CREDITO' || base.paymentMethod === 'CARTAO_CREDITO' || formatted.paymentMethod === 'CARTAO_CREDITO' || hasRealCard;

              const isPix = !isExplicitCard && (formatted.paymentMethod === 'PIX' || isPixExpense(formatted));
              const isBoleto = !isExplicitCard && (formatted.paymentMethod === 'BOLETO' || isBoletoExpense(formatted));

              const mergedPaymentMethod = isExplicitCard
                ? 'CARTAO_CREDITO'
                : isPix
                ? 'PIX'
                : isBoleto
                ? 'BOLETO'
                : (override.paymentMethod || base.paymentMethod);
              const isCard = mergedPaymentMethod === 'CARTAO_CREDITO';

              let finalStatus = override.status || base.status;
              if (hasRecentStatus && recentStatus) {
                finalStatus = recentStatus.status;
              }

              const preservedCreatedAt =
                pickEarlierTimestamp(existing.createdAt, formatted.createdAt) ||
                existing.createdAt ||
                formatted.createdAt;

              // Merge seguro e não destrutivo: dados preexistentes nunca são apagados
              const merged: Expense = {
                ...base,
                ...override,
                description: override.description || base.description,
                amount: override.amount || base.amount,
                date: override.date || base.date,
                referenceMonth: override.referenceMonth || base.referenceMonth,
                status: finalStatus,
                categoryId: override.categoryId || base.categoryId,
                categoryName: override.categoryName || base.categoryName,
                paymentMethod: mergedPaymentMethod,
                paymentMethodId: isCard ? (override.paymentMethodId !== undefined ? override.paymentMethodId : base.paymentMethodId) : (isPix ? 'b9o05RzQlt76qv8vTewi' : base.paymentMethodId),
                paymentMethodName: isCard ? (override.paymentMethodName !== undefined ? override.paymentMethodName : base.paymentMethodName) : (isPix ? 'PIX' : isBoleto ? 'BOLETO' : base.paymentMethodName),
                cardId: isCard ? (override.cardId !== undefined ? override.cardId : base.cardId) : undefined,
                cardName: isCard ? (override.cardName !== undefined ? override.cardName : base.cardName) : undefined,
                isInstallment: override.isInstallment ?? base.isInstallment,
                isIndefinite: override.isIndefinite ?? base.isIndefinite,
                installmentNumber: override.installmentNumber ?? base.installmentNumber,
                totalInstallments: override.totalInstallments ?? base.totalInstallments,
                installmentPurchaseId: override.installmentPurchaseId || base.installmentPurchaseId,
                notes: override.notes !== undefined ? override.notes : base.notes,
                createdAt: preservedCreatedAt,
              };
              if (
                existing.paymentMethod !== merged.paymentMethod ||
                existing.cardId !== merged.cardId ||
                existing.cardName !== merged.cardName ||
                existing.amount !== merged.amount ||
                existing.description !== merged.description ||
                existing.status !== merged.status ||
                existing.createdAt !== merged.createdAt
              ) {
                map.set(pgExp.id, merged);
                hasChange = true;
                // Só grava no Firestore quando o PostgreSQL for comprovadamente mais recente!
                if (pgIsStrictlyNewer && currentUser?.uid && !isDemoUser) {
                  setDoc(doc(db, 'expenses', formatted.id), sanitizeData(merged), { merge: true }).catch(() => {});
                }
              } else if (existingTime > pgTime + 1000 && existing.status !== pgExp.status && currentUser && !isDemoUser) {
                // Firestore está mais recente que o PostgreSQL: atualiza PostgreSQL em background para curar dessincronização
                updateExpenseInPostgres(existing.id, { status: existing.status, updatedAt: existing.updatedAt }, token).catch(() => {});
              }
            }
          });
          return hasChange ? Array.from(map.values()) : prev;
        });
      }

      // 6. Mesclar Custom Payment Methods do PostgreSQL
      if (Array.isArray(pgData.paymentMethods) && pgData.paymentMethods.length > 0) {
        setPaymentMethods((prev) => {
          const map = new Map<string, CustomPaymentMethod>();
          prev.filter((p) => !p.id.startsWith('demo')).forEach((pm) => map.set(pm.id, pm));
          let hasNew = false;
          pgData.paymentMethods.forEach((pgPm: any) => {
            const formatted: CustomPaymentMethod = {
              id: pgPm.id,
              userId: currentUser.uid || pgPm.userId || 'osaiasbrito@gmail.com',
              name: pgPm.name,
              type: (pgPm.type === 'PIX' || pgPm.type === 'BOLETO' || pgPm.type === 'CARTAO_DEBITO' || pgPm.type === 'DINHEIRO') ? pgPm.type : 'OUTROS',
              details: pgPm.details || pgPm.notes || undefined,
              color: pgPm.color || '#475569',
              isActive: pgPm.isActive !== false,
              createdAt: pgPm.createdAt || new Date().toISOString(),
              updatedAt: pgPm.updatedAt || new Date().toISOString(),
            };
            if (!map.has(pgPm.id)) {
              map.set(pgPm.id, formatted);
              hasNew = true;
            }
          });
          return hasNew ? Array.from(map.values()) : prev;
        });
      }

      // 7. Mesclar Abatimentos do PostgreSQL
      if (Array.isArray(pgData.abatimentos) && pgData.abatimentos.length > 0) {
        setAbatimentos((prev) => {
          const map = new Map<string, Abatimento>();
          prev.filter((a) => !a.id.startsWith('demo') && !deletedRecordIdsRef.current.has(a.id)).forEach((a) => map.set(a.id, a));
          let hasNew = false;
          pgData.abatimentos.forEach((pgAb: any) => {
            if (deletedRecordIdsRef.current.has(pgAb.id)) return;
            const refMonth = pgAb.referenceMonth || (pgAb.date ? pgAb.date.substring(0, 7) : '');
            const formatted: Abatimento = {
              id: pgAb.id,
              userId: currentUser.uid || pgAb.userId || 'osaiasbrito@gmail.com',
              referenceMonth: refMonth,
              date: pgAb.date || `${refMonth}-01`,
              amount: Number(pgAb.amount) || 0,
              targetType: pgAb.targetType || 'CREDIT_CARD',
              cardId: pgAb.cardId || undefined,
              cardName: pgAb.cardName || undefined,
              paymentMethod: pgAb.paymentMethod || undefined,
              paymentMethodId: pgAb.paymentMethodId || undefined,
              paymentMethodName: pgAb.paymentMethodName || undefined,
              description: pgAb.description || 'Abatimento de Pagamento',
              sourceMethod: pgAb.sourceMethod || undefined,
              notes: pgAb.notes || '',
              createdAt: pgAb.createdAt || new Date().toISOString(),
              updatedAt: pgAb.updatedAt || new Date().toISOString(),
            };
            if (!map.has(pgAb.id)) {
              map.set(pgAb.id, formatted);
              hasNew = true;
              if (currentUser?.uid && !isDemoUser) {
                setDoc(doc(db, 'abatimentos', formatted.id), sanitizeData(formatted), { merge: true }).catch(() => {});
              }
            }
          });
          return hasNew ? Array.from(map.values()) : prev;
        });
      }
    } catch (err) {
      console.warn('Aviso ao sincronizar dados externos do PostgreSQL:', err);
    } finally {
      setTimeout(() => {
        isRefreshingFromPgRef.current = false;
      }, 5000);
    }
  }, [currentUser, isDemoUser]);

  // Sincronização em tempo real ultra-rápida (SSE + Polling de Alta Frequência)
  useEffect(() => {
    if (!currentUser || isDemoUser) return;

    // Sincronização inicial imediata
    refreshDataFromPostgres();

    // 1. Conexão Server-Sent Events (SSE) para atualização instantânea em milissegundos
    let eventSource: EventSource | null = null;
    try {
      const sseUrl =
        typeof window !== 'undefined' && window.location.hostname.includes('netlify.app')
          ? `${CLOUD_RUN_URL}/api/events/live-sync`
          : '/api/events/live-sync';
      eventSource = new EventSource(sseUrl);
      
      eventSource.addEventListener('atendimento_synced', () => {
        refreshDataFromPostgres();
      });

      eventSource.addEventListener('data_refreshed', () => {
        refreshDataFromPostgres();
      });

      eventSource.onmessage = () => {
        refreshDataFromPostgres();
      };

      eventSource.onerror = () => {
        // Fallback ativo se a conexão SSE oscilar
      };
    } catch (e) {
      console.warn('Conexão SSE não disponível, utilizando polling dinâmico:', e);
    }

    // 2. Polling rápido de alta frequência (a cada 4 segundos) para garantia total
    const intervalId = setInterval(() => {
      refreshDataFromPostgres();
    }, 4000);

    // 3. Recarregar instantaneamente quando o usuário foca ou altera para a aba
    const handleFocus = () => {
      refreshDataFromPostgres();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshDataFromPostgres();
      }
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      if (eventSource) {
        eventSource.close();
      }
      clearInterval(intervalId);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [currentUser, isDemoUser, refreshDataFromPostgres]);

  // Effective salaries for selected month (including standardized salary if no specific entry)
  const effectiveSalariesForMonth = useMemo(() => {
    return getEffectiveSalariesForMonth(selectedMonth, salaries, settings, incomes);
  }, [selectedMonth, salaries, settings, incomes]);

  // Limpa automaticamente cópias duplicadas antigas de Renda Extra salvas dentro de Salários
  const cleanedDuplicateSalariesRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!currentUser || isDemoUser || salaries.length === 0 || incomes.length === 0) return;

    const duplicates = salaries.filter((s) => {
      if (!s?.id || cleanedDuplicateSalariesRef.current.has(s.id)) return false;
      const monthIncs = getEffectiveIncomesForMonth(s.referenceMonth, incomes);
      return isDuplicateExtraIncomeSalary(s, monthIncs);
    });

    if (duplicates.length === 0) return;

    duplicates.forEach((dup) => cleanedDuplicateSalariesRef.current.add(dup.id));
    const dupIds = duplicates.map((d) => d.id);
    registerDeletedIds(dupIds);
    setSalaries((prev) => prev.filter((s) => !dupIds.includes(s.id)));

    (async () => {
      const token = await getSafeUserToken(currentUser);
      const effectiveUserId = getEffectiveDatabaseUserId();
      for (const dup of duplicates) {
        try {
          await deleteEntityFromPostgres('salaries', dup.id, effectiveUserId, token);
        } catch {}
        try {
          await deleteDoc(doc(db, 'salaries', dup.id));
        } catch {}
      }
    })();
  }, [salaries, incomes, currentUser, isDemoUser]);

  // Effective extra incomes for selected month (recurring standard + month punctual)
  const effectiveIncomesForMonth = useMemo(() => {
    return getEffectiveIncomesForMonth(selectedMonth, incomes);
  }, [selectedMonth, incomes]);

  // Effective abatimentos for selected month
  const effectiveAbatimentosForMonth = useMemo(() => {
    return getEffectiveAbatimentosForMonth(selectedMonth, abatimentos);
  }, [selectedMonth, abatimentos]);

  // Financial summary for selected month (inclui Salário Fixo + Renda Extra - Abatimentos)
  const monthSummary = useMemo(() => {
    return calculateMonthSummary(
      selectedMonth,
      salaries,
      incomes,
      expenses,
      settings,
      abatimentos
    );
  }, [selectedMonth, salaries, incomes, expenses, settings, abatimentos]);

  // Installments & Single expenses summary for selected month
  const monthInstallmentsAndSingleSummary = useMemo(() => {
    return calculateMonthInstallmentsAndSingleSummary(selectedMonth, expenses, installmentPurchases);
  }, [selectedMonth, expenses, installmentPurchases]);

  // Credit cards summary (com abatimentos deduzidos da fatura)
  const cardLimitSummaries = useMemo(() => {
    return creditCards.map((card) =>
      calculateCardLimit(card, expenses, selectedMonth, installmentPurchases, creditCards, abatimentos)
    );
  }, [creditCards, expenses, selectedMonth, installmentPurchases, abatimentos]);

  // Filtered expenses
  const filteredExpenses = useMemo(() => {
    return expenses.filter((e) => {
      const expMonth = e.referenceMonth || (e.date ? e.date.substring(0, 7) : '');

      // Month filter: default to selectedMonth unless explicitly 'ALL' or custom month
      if (filters.referenceMonth === 'ALL') {
        // Show all months
      } else if (filters.referenceMonth && filters.referenceMonth !== 'SELECTED') {
        if (expMonth !== filters.referenceMonth) return false;
      } else {
        // Default: strictly filter by selectedMonth
        if (expMonth !== selectedMonth) return false;
      }
      // Year filter
      if (filters.year !== 'ALL') {
        if (!expMonth.startsWith(filters.year)) return false;
      }
      // Category filter
      if (filters.categoryId !== 'ALL') {
        const catFilterLower = filters.categoryId.toLowerCase().trim();
        const catIdMatch = e.categoryId === filters.categoryId;
        const catNameMatch = e.categoryName?.toLowerCase().trim() === catFilterLower;
        if (!catIdMatch && !catNameMatch) return false;
      }
      // Payment method filter
      if (filters.paymentMethod !== 'ALL') {
        if (e.paymentMethod !== filters.paymentMethod) return false;
      }
      // Card filter
      if (filters.cardId !== 'ALL') {
        const cardMatch =
          e.cardId === filters.cardId ||
          isExpenseMatchingCard(e, filters.cardId, '', creditCards, categories, installmentPurchases);
        if (!cardMatch) return false;
      }
      // Installment type filter (ALL | A_VISTA | A_VISTA_NAO_RECORRENTE | A_VISTA_RECORRENTE | PARCELADA)
      if (filters.installmentType && filters.installmentType !== 'ALL') {
        const isInstallment = Boolean(e.isInstallment && e.totalInstallments && e.totalInstallments > 1);
        const isRecurringSingle = !isInstallment && isRecurringSingleOrIndefiniteExpense(e, installmentPurchases);
        if (filters.installmentType === 'PARCELADA' && !isInstallment) return false;
        if (filters.installmentType === 'A_VISTA' && isInstallment) return false;
        if (filters.installmentType === 'A_VISTA_NAO_RECORRENTE' && (isInstallment || isRecurringSingle)) return false;
        if (filters.installmentType === 'A_VISTA_RECORRENTE' && (isInstallment || !isRecurringSingle)) return false;
      }
      // Status filter
      if (filters.status !== 'ALL') {
        if (e.status !== filters.status) return false;
      }
      // Min amount
      if (filters.minAmount !== undefined && filters.minAmount > 0) {
        if (e.amount < filters.minAmount) return false;
      }
      // Max amount
      if (filters.maxAmount !== undefined && filters.maxAmount > 0) {
        if (e.amount > filters.maxAmount) return false;
      }
      // Search query: description, category, notes, card name, and date (raw & DD/MM/YYYY)
      if (filters.searchQuery.trim()) {
        const queryLower = filters.searchQuery.trim().toLowerCase();
        const descMatch = e.description?.toLowerCase().includes(queryLower);
        const catMatch = e.categoryName?.toLowerCase().includes(queryLower);
        const notesMatch = e.notes?.toLowerCase().includes(queryLower);
        const cardMatch = e.cardName?.toLowerCase().includes(queryLower);

        // Date matching: support both ISO (2026-08-21) and BR format (21/08/2026 or 21/08)
        const rawDate = (e.date || '').toLowerCase();
        let dateBR = '';
        if (e.date && e.date.includes('-')) {
          const parts = e.date.split('-');
          if (parts.length === 3) {
            dateBR = `${parts[2]}/${parts[1]}/${parts[0]}`;
          }
        }
        const dateMatch = rawDate.includes(queryLower) || (dateBR && dateBR.includes(queryLower));

        if (!descMatch && !catMatch && !notesMatch && !cardMatch && !dateMatch) return false;
      }
      return true;
    }).sort((a, b) => {
      // Ordem cronológica de lançamento (data e hora): mais antigo primeiro, novo lançamento sempre no último da fila
      const timeA = getExpenseLaunchTimestampMs(a);
      const timeB = getExpenseLaunchTimestampMs(b);
      if (timeA !== timeB) return timeA - timeB;
      const dateCmp = (a.date || '').localeCompare(b.date || '');
      if (dateCmp !== 0) return dateCmp;
      return (a.id || '').localeCompare(b.id || '');
    });
  }, [expenses, filters, selectedMonth, creditCards, categories, installmentPurchases]);

  // ================= CRUD IMPLEMENTATIONS ================= //

  // Salary CRUD
  const addSalary = async (data: Omit<Salary, 'id' | 'userId' | 'createdAt' | 'updatedAt'>): Promise<string> => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    if (isDataEntryBlocked) {
      throw new Error('Seu período de teste de 30 dias expirou. Efetue o pagamento da taxa definida pelo Super Usuário para liberar novos lançamentos.');
    }
    const nowIso = new Date().toISOString();

    if (isDemoUser) {
      const newId = `demo-sal-${Date.now()}`;
      const newItem: Salary = { ...data, id: newId, userId: currentUser.uid, createdAt: nowIso, updatedAt: nowIso };
      setSalaries((prev) => [newItem, ...prev]);
      return newId;
    }

    const docRef = await addDoc(collection(db, 'salaries'), sanitizeData({
      ...data,
      userId: currentUser.uid,
      createdAt: nowIso,
      updatedAt: nowIso,
      serverCreatedAt: serverTimestamp(),
    }));
    return docRef.id;
  };

  const isVirtualSalaryId = (salaryId?: string) =>
    Boolean(salaryId && (salaryId.startsWith('std-salary-') || salaryId.startsWith('recurring-salary-')));

  const updateSalary = async (id: string, data: Partial<Salary>): Promise<void> => {
    const nowIso = new Date().toISOString();
    if (isVirtualSalaryId(id)) {
      const virtualSal = effectiveSalariesForMonth.find((s) => s.id === id);
      const month =
        data.referenceMonth ||
        virtualSal?.referenceMonth ||
        (id.startsWith('std-salary-')
          ? id.replace('std-salary-', '')
          : id.slice('recurring-salary-'.length, 'recurring-salary-'.length + 7));
      await addSalary({
        amount: data.amount ?? virtualSal?.amount ?? settings?.defaultSalaryAmount ?? 0,
        payDate:
          data.payDate ??
          virtualSal?.payDate ??
          `${month}-${String(settings?.defaultSalaryPayDay || 5).padStart(2, '0')}`,
        referenceMonth: month,
        description:
          data.description ??
          virtualSal?.description ??
          settings?.defaultSalaryDescription ??
          'Salário Mensal Base (Padrão)',
        status: data.status ?? virtualSal?.status ?? 'RECEIVED',
        isStandardDefault: data.isStandardDefault ?? virtualSal?.isStandardDefault ?? false,
        repeatMonthly: data.repeatMonthly ?? virtualSal?.repeatMonthly ?? false,
      });
      return;
    }

    if (isDemoUser) {
      setSalaries((prev) => prev.map((s) => (s.id === id ? { ...s, ...data, updatedAt: nowIso } : s)));
      return;
    }

    const existing = salaries.find((s) => s.id === id);
    const mergedPayload = {
      ...(existing
        ? {
            userId: existing.userId,
            amount: existing.amount,
            referenceMonth: existing.referenceMonth,
            payDate: existing.payDate,
            description: existing.description,
            status: existing.status,
            createdAt: existing.createdAt,
          }
        : {}),
      ...data,
      userId: data.userId || existing?.userId || currentUser?.uid || 'osaiasbrito@gmail.com',
      updatedAt: nowIso,
      serverUpdatedAt: serverTimestamp(),
    };

    await setDoc(doc(db, 'salaries', id), sanitizeData(mergedPayload), { merge: true });
    setSalaries((prev) => prev.map((s) => (s.id === id ? { ...s, ...data, updatedAt: nowIso } : s)));
  };

  const deleteSalary = async (id: string): Promise<void> => {
    if (isVirtualSalaryId(id)) return;
    registerDeletedIds([id]);
    setSalaries((prev) => prev.filter((s) => s.id !== id && !deletedRecordIdsRef.current.has(s.id)));
    if (isDemoUser || !currentUser) return;
    const token = await getSafeUserToken(currentUser);
    const effectiveUserId = getEffectiveDatabaseUserId();
    try {
      await deleteEntityFromPostgres('salaries', id, effectiveUserId, token);
    } catch {}
    try {
      await deleteDoc(doc(db, 'salaries', id));
    } catch (err) {
      console.warn('Aviso Firestore ao excluir salário:', err);
    }
  };

  const toggleSalaryStatus = async (id: string, currentStatus: 'RECEIVED' | 'PENDING'): Promise<void> => {
    const nextStatus = currentStatus === 'RECEIVED' ? 'PENDING' : 'RECEIVED';
    // If it's a virtual standard/recurring salary (id starts with std-salary- or recurring-salary-)
    if (isVirtualSalaryId(id)) {
      const virtualSal = effectiveSalariesForMonth.find((s) => s.id === id);
      const month =
        virtualSal?.referenceMonth ||
        (id.startsWith('std-salary-')
          ? id.replace('std-salary-', '')
          : id.slice('recurring-salary-'.length, 'recurring-salary-'.length + 7));
      // Create a real salary entry for this month with the toggled status
      await addSalary({
        amount: virtualSal?.amount ?? settings?.defaultSalaryAmount ?? 0,
        payDate:
          virtualSal?.payDate ||
          `${month}-${String(settings?.defaultSalaryPayDay || 5).padStart(2, '0')}`,
        referenceMonth: month,
        description:
          virtualSal?.description ||
          settings?.defaultSalaryDescription ||
          'Salário Mensal Base (Padrão)',
        status: nextStatus,
        isStandardDefault: true,
        repeatMonthly: true,
      });
      return;
    }
    await updateSalary(id, { status: nextStatus });
  };

  const setDefaultSalary = async (data: {
    amount: number;
    payDay?: number;
    description?: string;
    status?: 'RECEIVED' | 'PENDING';
    active?: boolean;
  }): Promise<void> => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    if (isDataEntryBlocked) {
      throw new Error('Seu período de teste de 30 dias expirou. Efetue o pagamento da taxa definida pelo Super Usuário para liberar novos lançamentos.');
    }
    await updateSettings({
      defaultSalaryAmount: data.amount,
      defaultSalaryPayDay: data.payDay !== undefined ? data.payDay : 5,
      defaultSalaryDescription: data.description !== undefined ? data.description : 'Salário Mensal Base (Padrão)',
      defaultSalaryStatus: data.status !== undefined ? data.status : 'RECEIVED',
      defaultSalaryActive: data.active !== undefined ? data.active : true,
    });

    // Também sincroniza o valor com registros de salário base existentes do usuário
    const baseSalaries = salaries.filter((s) => {
      if (isVirtualSalaryId(s.id)) return false;
      if (s.isStandardDefault) return true;
      const desc = (s.description || '').toLowerCase().trim();
      return desc.includes('salário mensal') || desc.includes('salario mensal') || desc === 'salário' || desc === 'salario';
    });

    for (const s of baseSalaries) {
      await updateSalary(s.id, {
        amount: data.amount,
        isStandardDefault: true,
        ...(data.payDay ? { payDate: `${s.referenceMonth}-${String(data.payDay).padStart(2, '0')}` } : {}),
      });
    }
  };

  // Income CRUD
  const addIncome = async (data: Omit<ExtraIncome, 'id' | 'userId' | 'createdAt' | 'updatedAt'>): Promise<string> => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    if (isDataEntryBlocked) {
      throw new Error('Seu período de teste de 30 dias expirou. Efetue o pagamento da taxa definida pelo Super Usuário para liberar novos lançamentos.');
    }
    const nowIso = new Date().toISOString();

    if (isDemoUser) {
      const newId = `demo-inc-${Date.now()}`;
      const newItem: ExtraIncome = { ...data, id: newId, userId: currentUser.uid, createdAt: nowIso, updatedAt: nowIso };
      setIncomes((prev) => [newItem, ...prev]);
      return newId;
    }

    const docRef = await addDoc(collection(db, 'incomes'), sanitizeData({
      ...data,
      userId: currentUser.uid,
      createdAt: nowIso,
      updatedAt: nowIso,
      serverCreatedAt: serverTimestamp(),
    }));
    return docRef.id;
  };

  const updateIncome = async (id: string, data: Partial<ExtraIncome>): Promise<void> => {
    const nowIso = new Date().toISOString();
    if (isDemoUser) {
      setIncomes((prev) => prev.map((i) => (i.id === id ? { ...i, ...data, updatedAt: nowIso } : i)));
      return;
    }
    await updateDoc(doc(db, 'incomes', id), sanitizeData({ ...data, updatedAt: nowIso, serverUpdatedAt: serverTimestamp() }));
  };

  const deleteIncome = async (id: string): Promise<void> => {
    registerDeletedIds([id]);
    setIncomes((prev) => prev.filter((s) => s.id !== id && !deletedRecordIdsRef.current.has(s.id)));
    if (isDemoUser || !currentUser) return;
    const token = await getSafeUserToken(currentUser);
    const effectiveUserId = getEffectiveDatabaseUserId();
    try {
      await deleteEntityFromPostgres('incomes', id, effectiveUserId, token);
    } catch {}
    try {
      await deleteDoc(doc(db, 'incomes', id));
    } catch (err) {
      console.warn('Aviso Firestore ao excluir receita extra:', err);
    }
  };

  const toggleIncomeStatus = async (id: string, currentStatus: 'RECEIVED' | 'PENDING'): Promise<void> => {
    const nextStatus = currentStatus === 'RECEIVED' ? 'PENDING' : 'RECEIVED';
    await updateIncome(id, { status: nextStatus });
  };

  // Abatimentos / Adiantamentos CRUD
  const addAbatimento = async (data: Omit<Abatimento, 'id' | 'createdAt' | 'updatedAt'>): Promise<string> => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    if (isDataEntryBlocked) {
      throw new Error('Seu período de teste expirou. Efetue o pagamento da taxa para liberar novos lançamentos.');
    }
    const nowIso = new Date().toISOString();
    const refMonth = data.referenceMonth || (data.date ? data.date.substring(0, 7) : selectedMonth);
    const targetUserId = currentUser.uid || 'osaiasbrito@gmail.com';

    if (isDemoUser) {
      const newId = `demo-abat-${Date.now()}`;
      const newItem: Abatimento = {
        ...data,
        id: newId,
        userId: targetUserId,
        referenceMonth: refMonth,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      setAbatimentos((prev) => [newItem, ...prev]);
      return newId;
    }

    const docRef = doc(collection(db, 'abatimentos'));
    const newId = docRef.id;
    const newItem: Abatimento = {
      ...data,
      id: newId,
      userId: targetUserId,
      referenceMonth: refMonth,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    // Atualização otimista imediata no estado local
    setAbatimentos((prev) => [newItem, ...prev.filter((a) => a.id !== newId)]);

    try {
      await setDoc(docRef, sanitizeData({
        ...newItem,
        serverCreatedAt: serverTimestamp(),
        serverUpdatedAt: serverTimestamp(),
      }));

      const token = await getSafeUserToken(currentUser);
      saveAbatimentoToPostgres(newItem, targetUserId, token).catch((e) =>
        console.warn('Aviso ao sincronizar abatimento no PostgreSQL:', e)
      );
    } catch (err) {
      console.warn('Aviso ao salvar abatimento no Firestore:', err);
    }

    return newId;
  };

  const deleteAbatimento = async (id: string): Promise<void> => {
    registerDeletedIds([id]);
    setAbatimentos((prev) => prev.filter((a) => a.id !== id && !deletedRecordIdsRef.current.has(a.id)));

    if (isDemoUser || !currentUser) return;

    const token = await getSafeUserToken(currentUser);
    const targetUserId = getEffectiveDatabaseUserId();

    try {
      await deleteAbatimentoFromPostgres(id, targetUserId, token);
    } catch (e) {
      console.warn('Aviso ao excluir abatimento do PostgreSQL:', e);
    }

    try {
      await deleteDoc(doc(db, 'abatimentos', id));
    } catch (err) {
      console.warn('Aviso Firestore ao excluir abatimento:', err);
    }
  };

  // Expense CRUD
  const addExpense = async (data: Omit<Expense, 'id' | 'userId' | 'createdAt' | 'updatedAt'>): Promise<string> => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    if (isDataEntryBlocked) {
      throw new Error('Seu período de teste de 30 dias expirou. Efetue o pagamento da taxa definida pelo Super Usuário para liberar novos lançamentos.');
    }
    const nowIso = new Date().toISOString();

    if (isDemoUser) {
      const newId = `demo-exp-${Date.now()}`;
      const newItem: Expense = { ...data, id: newId, userId: currentUser.uid, createdAt: nowIso, updatedAt: nowIso };
      setExpenses((prev) => [...prev, newItem]);
      return newId;
    }

    const expDocRef = doc(collection(db, 'expenses'));
    const newId = expDocRef.id;
    const newItem: Expense = { ...data, id: newId, userId: currentUser.uid, createdAt: nowIso, updatedAt: nowIso };

    // Optimistic local state update: append at the end of the queue (launch order)
    setExpenses((prev) => [...prev.filter((e) => e.id !== newId), newItem]);

    try {
      await setDoc(expDocRef, sanitizeData({
        ...data,
        userId: currentUser.uid,
        createdAt: nowIso,
        updatedAt: nowIso,
        serverCreatedAt: serverTimestamp(),
      }));
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `expenses/${newId}`);
    }

    return newId;
  };

  const updateExpense = async (
    id: string,
    data: Partial<Expense>,
    updateAllInstallments: boolean = false
  ): Promise<void> => {
    const nowIso = new Date().toISOString();
    const targetExp = expenses.find((e) => e.id === id);

    if (isDemoUser) {
      if (updateAllInstallments && targetExp?.installmentPurchaseId) {
        setExpenses((prev) =>
          prev.map((e) =>
            e.installmentPurchaseId === targetExp.installmentPurchaseId
              ? {
                  ...e,
                  paymentMethod: data.paymentMethod ?? e.paymentMethod,
                  cardId: data.cardId !== undefined ? data.cardId : e.cardId,
                  cardName: data.cardName !== undefined ? data.cardName : e.cardName,
                  categoryId: data.categoryId ?? e.categoryId,
                  categoryName: data.categoryName ?? e.categoryName,
                  updatedAt: nowIso,
                  ...(e.id === id ? data : {}),
                }
              : e.id === id
              ? { ...e, ...data, updatedAt: nowIso }
              : e
          )
        );
        setInstallmentPurchases((prev) =>
          prev.map((p) =>
            p.id === targetExp.installmentPurchaseId
              ? {
                  ...p,
                  cardId: data.cardId || p.cardId,
                  cardName: data.cardName || p.cardName,
                  categoryId: data.categoryId || p.categoryId,
                  categoryName: data.categoryName || p.categoryName,
                  updatedAt: nowIso,
                }
              : p
          )
        );
        return;
      }

      setExpenses((prev) => prev.map((e) => (e.id === id ? { ...e, ...data, updatedAt: nowIso } : e)));
      return;
    }

    // Firestore implementation
    if (updateAllInstallments && targetExp?.installmentPurchaseId) {
      // Atualização imediata no estado local para garantir resposta instantânea da UI
      setExpenses((prev) =>
        prev.map((e) =>
          e.installmentPurchaseId === targetExp.installmentPurchaseId
            ? {
                ...e,
                paymentMethod: data.paymentMethod ?? e.paymentMethod,
                paymentMethodId: data.paymentMethodId !== undefined ? data.paymentMethodId : e.paymentMethodId,
                paymentMethodName: data.paymentMethodName !== undefined ? data.paymentMethodName : e.paymentMethodName,
                cardId: data.cardId !== undefined ? data.cardId : e.cardId,
                cardName: data.cardName !== undefined ? data.cardName : e.cardName,
                categoryId: data.categoryId ?? e.categoryId,
                categoryName: data.categoryName ?? e.categoryName,
                updatedAt: nowIso,
                ...(e.id === id ? data : {}),
              }
            : e.id === id
            ? { ...e, ...data, updatedAt: nowIso }
            : e
        )
      );
      setInstallmentPurchases((prev) =>
        prev.map((p) =>
          p.id === targetExp.installmentPurchaseId
            ? {
                ...p,
                cardId: data.cardId !== undefined ? data.cardId : p.cardId,
                cardName: data.cardName !== undefined ? data.cardName : p.cardName,
                categoryId: data.categoryId || p.categoryId,
                categoryName: data.categoryName || p.categoryName,
                updatedAt: nowIso,
              }
            : p
        )
      );

      const relatedExpenses = expenses.filter(
        (e) => e.installmentPurchaseId === targetExp.installmentPurchaseId
      );
      const batch = writeBatch(db);
      relatedExpenses.forEach((rel) => {
        const docRef = doc(db, 'expenses', rel.id);
        const updatePayload: any = {
          updatedAt: nowIso,
          serverUpdatedAt: serverTimestamp(),
        };
        if (data.paymentMethod !== undefined) updatePayload.paymentMethod = data.paymentMethod;
        if (data.paymentMethodId !== undefined) updatePayload.paymentMethodId = data.paymentMethodId;
        if (data.paymentMethodName !== undefined) updatePayload.paymentMethodName = data.paymentMethodName;
        if (data.cardId !== undefined) updatePayload.cardId = data.cardId;
        if (data.cardName !== undefined) updatePayload.cardName = data.cardName;
        if (data.categoryId !== undefined) updatePayload.categoryId = data.categoryId;
        if (data.categoryName !== undefined) updatePayload.categoryName = data.categoryName;
        if (rel.id === id) {
          Object.assign(updatePayload, sanitizeData(data));
        }
        batch.update(docRef, sanitizeData(updatePayload));
      });

      const purchaseRef = doc(db, 'installmentPurchases', targetExp.installmentPurchaseId);
      batch.update(
        purchaseRef,
        sanitizeData({
          cardId: data.cardId,
          cardName: data.cardName,
          categoryId: data.categoryId,
          categoryName: data.categoryName,
          updatedAt: nowIso,
          serverUpdatedAt: serverTimestamp(),
        })
      );
      await batch.commit();
      return;
    }

    // Atualização otimista no estado local para garantir que a UI e a sincronização em segundo plano nunca percam dados
    const existingExpense = expenses.find((e) => e.id === id);
    setExpenses((prev) =>
      prev.map((e) => (e.id === id ? { ...e, ...data, updatedAt: nowIso } : e))
    );

    if (data.status) {
      recentStatusUpdatesRef.current.set(id, { status: data.status, timestamp: Date.now() });
    }

    if (currentUser?.uid && !isDemoUser) {
      try {
        await setDoc(
          doc(db, 'expenses', id),
          sanitizeData({
            userId: existingExpense?.userId || currentUser.uid,
            ...data,
            updatedAt: nowIso,
            serverUpdatedAt: serverTimestamp(),
          }),
          { merge: true }
        );
      } catch (err) {
        console.warn('Aviso ao salvar despesa no Firestore:', err);
      }
    }

    // Atualização direta e imediata no PostgreSQL para garantia total de persistência
    try {
      const token = await getSafeUserToken(currentUser);
      await updateExpenseInPostgres(id, { ...data, updatedAt: nowIso }, token);
    } catch (pgErr) {
      console.warn('Aviso ao atualizar despesa no PostgreSQL:', pgErr);
    }
  };

  const deleteExpense = async (
    id: string,
    options?: { deleteFutureInstallments?: boolean; deleteAllInstallments?: boolean }
  ): Promise<void> => {
    const targetExpense = expenses.find((e) => e.id === id);
    const idsToDelete = new Set<string>([id]);
    let purchaseIdToDelete: string | undefined;

    if (targetExpense && (options?.deleteFutureInstallments || options?.deleteAllInstallments)) {
      if (targetExpense.installmentPurchaseId) {
        if (options.deleteAllInstallments || (targetExpense.installmentNumber && targetExpense.installmentNumber <= 1)) {
          purchaseIdToDelete = targetExpense.installmentPurchaseId;
          expenses
            .filter((e) => e.installmentPurchaseId === targetExpense.installmentPurchaseId)
            .forEach((e) => idsToDelete.add(e.id));
        } else {
          // Excluir esta parcela e todas as parcelas futuras vinculadas
          expenses
            .filter(
              (e) =>
                e.installmentPurchaseId === targetExpense.installmentPurchaseId &&
                ((e.installmentNumber || 0) >= (targetExpense.installmentNumber || 1) || (e.date && e.date >= targetExpense.date))
            )
            .forEach((e) => idsToDelete.add(e.id));
        }
      } else if (targetExpense.isInstallment) {
        const baseTitle = targetExpense.description.replace(/\s*\(\d+\/\d+\)\s*$/, '').trim().toLowerCase();
        expenses
          .filter((e) => {
            const curTitle = e.description.replace(/\s*\(\d+\/\d+\)\s*$/, '').trim().toLowerCase();
            if (curTitle !== baseTitle) return false;
            if (options.deleteAllInstallments || (targetExpense.installmentNumber && targetExpense.installmentNumber <= 1)) {
              return true;
            }
            return (e.installmentNumber || 0) >= (targetExpense.installmentNumber || 1) || (e.date && e.date >= targetExpense.date);
          })
          .forEach((e) => idsToDelete.add(e.id));
      }
    }

    const allIds = Array.from(idsToDelete);
    registerDeletedIds([...allIds, ...(purchaseIdToDelete ? [purchaseIdToDelete] : [])]);

    // Immediate state update for responsive UI feedback
    setExpenses((prev) => prev.filter((e) => !idsToDelete.has(e.id) && !deletedRecordIdsRef.current.has(e.id)));
    if (purchaseIdToDelete) {
      setInstallmentPurchases((prev) => prev.filter((p) => p.id !== purchaseIdToDelete));
    }

    if (isDemoUser || !currentUser) return;

    activeDeleteCountRef.current += 1;
    try {
      const token = await getSafeUserToken(currentUser);
      const effectiveUserId = getEffectiveDatabaseUserId();

      // 1. Delete from Firestore first & concurrently with PostgreSQL
      const firestoreDeletePromises: Promise<void>[] = allIds.map((expId) =>
        deleteDoc(doc(db, 'expenses', expId)).catch((err) => {
          console.warn(`Aviso ao excluir despesa ${expId} do Firestore:`, err);
        })
      );
      if (purchaseIdToDelete) {
        firestoreDeletePromises.push(
          deleteDoc(doc(db, 'installmentPurchases', purchaseIdToDelete)).catch((err) => {
            console.warn(`Aviso ao excluir parcelamento ${purchaseIdToDelete} do Firestore:`, err);
          })
        );
      }

      // 2. Delete from PostgreSQL (with tombstone recording and automatic retry on transient failure)
      const pgDeleteWork = async () => {
        if (purchaseIdToDelete) {
          await deleteEntityFromPostgres('installment_purchases', purchaseIdToDelete, effectiveUserId, token);
        }
        const res = await deleteEntityFromPostgres('expenses', id, effectiveUserId, token, {
          deleteFuture: options?.deleteFutureInstallments,
          deleteAll: options?.deleteAllInstallments,
        });
        if (res && Array.isArray(res.deletedIds) && res.deletedIds.length > 0) {
          registerDeletedIds(res.deletedIds);
          res.deletedIds.forEach((dId: string) => {
            if (!idsToDelete.has(dId) && dId !== purchaseIdToDelete) {
              deleteDoc(doc(db, 'expenses', dId)).catch(() => {});
            }
          });
        } else if (!res) {
          // Retry once if first request failed transiently
          await deleteEntityFromPostgres('expenses', id, effectiveUserId, token, {
            deleteFuture: options?.deleteFutureInstallments,
            deleteAll: options?.deleteAllInstallments,
          });
        }
        for (const extraId of allIds) {
          if (extraId !== id) {
            await deleteEntityFromPostgres('expenses', extraId, effectiveUserId, token);
          }
        }
      };

      await Promise.all([
        Promise.all(firestoreDeletePromises),
        pgDeleteWork().catch((pgErr) => {
          console.warn('Aviso ao excluir despesa(s) do PostgreSQL:', pgErr);
        }),
      ]);
    } finally {
      activeDeleteCountRef.current = Math.max(0, activeDeleteCountRef.current - 1);
    }
  };

  const deleteMultipleExpenses = async (
    expenseIds: string[],
    deleteAllLinkedInstallments: boolean = false
  ): Promise<{ deletedExpensesCount: number; deletedInstallmentsCount: number }> => {
    if (!expenseIds || expenseIds.length === 0) {
      return { deletedExpensesCount: 0, deletedInstallmentsCount: 0 };
    }

    const previousExpenses = [...expenses];
    const previousPurchases = [...installmentPurchases];

    const targetExpenseIdSet = new Set(expenseIds);
    const targetExpenses = expenses.filter((e) => targetExpenseIdSet.has(e.id));

    // If deleteAllLinkedInstallments is requested, collect all purchase IDs and all their linked expenses
    const purchaseIdsToDelete = new Set<string>();
    if (deleteAllLinkedInstallments) {
      targetExpenses.forEach((e) => {
        if (e.isInstallment && e.installmentPurchaseId) {
          purchaseIdsToDelete.add(e.installmentPurchaseId);
        }
      });
    }

    // Expand targetExpenseIdSet if linked installments are included
    if (purchaseIdsToDelete.size > 0) {
      expenses.forEach((e) => {
        if (e.installmentPurchaseId && purchaseIdsToDelete.has(e.installmentPurchaseId)) {
          targetExpenseIdSet.add(e.id);
        }
      });
    }

    const allExpenseIdsToDelete = Array.from(targetExpenseIdSet);
    const allPurchaseIdsToDelete = Array.from(purchaseIdsToDelete);

    // Register all IDs as deleted permanently in session & localStorage
    registerDeletedIds([...allExpenseIdsToDelete, ...allPurchaseIdsToDelete]);

    // Immediately update local state for responsive, zero-latency UI
    setExpenses((prev) => prev.filter((e) => !targetExpenseIdSet.has(e.id)));
    if (purchaseIdsToDelete.size > 0) {
      setInstallmentPurchases((prev) => prev.filter((p) => !purchaseIdsToDelete.has(p.id)));
    }

    if (!isDemoUser && currentUser) {
      activeDeleteCountRef.current += 1;
      try {
        const token = await getSafeUserToken(currentUser);
        const effectiveUserId = getEffectiveDatabaseUserId();

        // Query Firestore for any linked installment expenses not in memory
        if (purchaseIdsToDelete.size > 0) {
          for (const purchaseId of Array.from(purchaseIdsToDelete)) {
            try {
              const q = query(collection(db, 'expenses'), where('installmentPurchaseId', '==', purchaseId));
              const snap = await getDocs(q);
              snap.forEach((d) => {
                targetExpenseIdSet.add(d.id);
              });
            } catch (err) {
              console.warn('Erro ao consultar despesas vinculadas no Firestore:', err);
            }
          }
        }

        const finalExpenseIds = Array.from(targetExpenseIdSet);
        registerDeletedIds(finalExpenseIds);

        await Promise.all([
          (async () => {
            for (const pId of allPurchaseIdsToDelete) {
              await deleteEntityFromPostgres('installment_purchases', pId, effectiveUserId, token);
            }
            for (const eId of finalExpenseIds) {
              const res = await deleteEntityFromPostgres('expenses', eId, effectiveUserId, token);
              if (!res) {
                await deleteEntityFromPostgres('expenses', eId, effectiveUserId, token);
              }
            }
          })().catch((err) => {
            console.warn('Aviso ao excluir lote do PostgreSQL:', err);
          }),
          (async () => {
            for (const id of finalExpenseIds) {
              try {
                await deleteDoc(doc(db, 'expenses', id));
              } catch {}
            }
            for (const pId of allPurchaseIdsToDelete) {
              try {
                await deleteDoc(doc(db, 'installmentPurchases', pId));
              } catch {}
            }
          })().catch((err) => {
            console.warn('Aviso na exclusão em lote no Firestore:', err);
          }),
        ]);
      } finally {
        activeDeleteCountRef.current = Math.max(0, activeDeleteCountRef.current - 1);
      }
    }

    return {
      deletedExpensesCount: targetExpenseIdSet.size,
      deletedInstallmentsCount: purchaseIdsToDelete.size,
    };
  };

  const updateMultipleExpensesStatus = async (
    expenseIds: string[],
    targetStatus: 'PAGA' | 'PENDENTE'
  ): Promise<void> => {
    if (!expenseIds || expenseIds.length === 0) return;

    const idSet = new Set(expenseIds);
    const nowIso = new Date().toISOString();

    // Immediate state update
    setExpenses((prev) =>
      prev.map((e) => (idSet.has(e.id) ? { ...e, status: targetStatus, updatedAt: nowIso } : e))
    );

    expenseIds.forEach((eid) => {
      recentStatusUpdatesRef.current.set(eid, { status: targetStatus, timestamp: Date.now() });
    });

    if (!isDemoUser) {
      try {
        const expenseById = new Map<string, Expense>(expenses.map((e) => [e.id, e]));
        for (let i = 0; i < expenseIds.length; i += 300) {
          const chunk = expenseIds.slice(i, i + 300);
          const batch = writeBatch(db);
          for (const expId of chunk) {
            const existingExp = expenseById.get(expId);
            batch.set(
              doc(db, 'expenses', expId),
              sanitizeData({
                ...(existingExp?.userId || currentUser?.uid
                  ? { userId: existingExp?.userId || currentUser?.uid }
                  : {}),
                status: targetStatus,
                updatedAt: nowIso,
                serverUpdatedAt: serverTimestamp(),
              }),
              { merge: true }
            );
          }
          await batch.commit();
        }
      } catch (err) {
        console.error('Erro ao atualizar status das despesas em lote no Firestore:', err);
      }

      // Atualização imediata em lote no PostgreSQL
      try {
        const token = await getSafeUserToken(currentUser);
        await updateMultipleExpensesStatusInPostgres(expenseIds, targetStatus, token);
      } catch (pgErr) {
        console.warn('Aviso ao atualizar status em lote no PostgreSQL:', pgErr);
      }
    }
  };

  const toggleExpenseStatus = async (id: string, currentStatus: 'PAGA' | 'PENDENTE'): Promise<void> => {
    const nextStatus = currentStatus === 'PAGA' ? 'PENDENTE' : 'PAGA';
    await updateExpense(id, { status: nextStatus });
  };

  // Credit Card CRUD
  const addCreditCard = async (data: Omit<CreditCard, 'id' | 'userId' | 'createdAt' | 'updatedAt'>): Promise<string> => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    if (isDataEntryBlocked) {
      throw new Error('Seu período de teste de 30 dias expirou. Efetue o pagamento da taxa definida pelo Super Usuário para liberar novos lançamentos.');
    }
    const nowIso = new Date().toISOString();

    if (isDemoUser) {
      const newId = `demo-card-${Date.now()}`;
      const newItem: CreditCard = { ...data, id: newId, userId: currentUser.uid, createdAt: nowIso, updatedAt: nowIso };
      setCreditCards((prev) => [...prev, newItem]);
      return newId;
    }

    const docRef = await addDoc(collection(db, 'creditCards'), sanitizeData({
      ...data,
      userId: currentUser.uid,
      createdAt: nowIso,
      updatedAt: nowIso,
      serverCreatedAt: serverTimestamp(),
    }));
    return docRef.id;
  };

  const updateCreditCard = async (id: string, data: Partial<CreditCard>): Promise<void> => {
    const nowIso = new Date().toISOString();
    if (isDemoUser) {
      setCreditCards((prev) => prev.map((c) => (c.id === id ? { ...c, ...data, updatedAt: nowIso } : c)));
      return;
    }
    await updateDoc(doc(db, 'creditCards', id), sanitizeData({ ...data, updatedAt: nowIso, serverUpdatedAt: serverTimestamp() }));
  };

  const deleteCreditCard = async (id: string): Promise<void> => {
    if (isDemoUser) {
      setCreditCards((prev) => prev.filter((c) => c.id !== id));
      return;
    }
    await deleteDoc(doc(db, 'creditCards', id));
  };

  // Payment Methods (Outros Tipos) CRUD
  const addPaymentMethod = async (data: Omit<CustomPaymentMethod, 'id' | 'userId' | 'createdAt' | 'updatedAt'>): Promise<string> => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    if (isDataEntryBlocked) {
      throw new Error('Seu período de teste de 30 dias expirou. Efetue o pagamento da taxa definida pelo Super Usuário para liberar novos lançamentos.');
    }
    const nowIso = new Date().toISOString();

    if (isDemoUser) {
      const newId = `demo-pm-${Date.now()}`;
      const newItem: CustomPaymentMethod = { ...data, id: newId, userId: currentUser.uid, createdAt: nowIso, updatedAt: nowIso };
      setPaymentMethods((prev) => [...prev, newItem]);
      return newId;
    }

    const docRef = await addDoc(collection(db, 'paymentMethods'), sanitizeData({
      ...data,
      userId: currentUser.uid,
      createdAt: nowIso,
      updatedAt: nowIso,
      serverCreatedAt: serverTimestamp(),
    }));
    return docRef.id;
  };

  const updatePaymentMethod = async (id: string, data: Partial<CustomPaymentMethod>): Promise<void> => {
    const nowIso = new Date().toISOString();
    if (isDemoUser) {
      setPaymentMethods((prev) => prev.map((pm) => (pm.id === id ? { ...pm, ...data, updatedAt: nowIso } : pm)));
      return;
    }
    await updateDoc(doc(db, 'paymentMethods', id), sanitizeData({ ...data, updatedAt: nowIso, serverUpdatedAt: serverTimestamp() }));
  };

  const deletePaymentMethod = async (id: string): Promise<void> => {
    if (isDemoUser) {
      setPaymentMethods((prev) => prev.filter((pm) => pm.id !== id));
      return;
    }
    await deleteDoc(doc(db, 'paymentMethods', id));
  };

  // Batch Status Operations
  const markAllCardExpensesStatus = async (
    cardCanonicalId: string,
    cardCanonicalName: string,
    targetStatus: 'PAGA' | 'PENDENTE',
    month: string
  ): Promise<void> => {
    const targetExpenses = expenses.filter(
      (e) =>
        e.referenceMonth === month &&
        isExpenseMatchingCard(e, cardCanonicalId, cardCanonicalName, creditCards)
    );

    if (targetExpenses.length === 0) return;

    await updateMultipleExpensesStatus(
      targetExpenses.map((e) => e.id),
      targetStatus
    );
  };

  const markAllMethodExpensesStatus = async (
    method: PaymentMethod | string,
    targetStatus: 'PAGA' | 'PENDENTE',
    month: string
  ): Promise<void> => {
    const targetExpenses = expenses.filter(
      (e) => e.referenceMonth === month && (e.paymentMethod === method || e.paymentMethodId === method)
    );

    if (targetExpenses.length === 0) return;

    await updateMultipleExpensesStatus(
      targetExpenses.map((e) => e.id),
      targetStatus
    );
  };

  // Installment Purchases with automatic month distribution & cents precision
  const createInstallmentPurchase = async (purchaseData: {
    title: string;
    totalAmount: number;
    installmentCount: number;
    startMonth: string;
    cardId: string;
    cardName?: string;
    categoryId: string;
    categoryName: string;
    defaultDay?: number;
    isIndefinite?: boolean;
    monthlyAmount?: number;
  }): Promise<string> => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    if (isDataEntryBlocked) {
      throw new Error('Seu período de teste de 30 dias expirou. Efetue o pagamento da taxa definida pelo Super Usuário para liberar novos lançamentos.');
    }
    const nowIso = new Date().toISOString();

    const isIndefinite = !!purchaseData.isIndefinite;
    const count = isIndefinite ? 6 : (purchaseData.installmentCount || 2);
    const card = creditCards.find((c) => c.id === purchaseData.cardId);
    const cardName = purchaseData.cardName || card?.name || 'Cartão Crédito';

    // 1. Create parent installment purchase
    const masterPurchaseData: Omit<InstallmentPurchase, 'id'> = {
      userId: currentUser.uid,
      title: purchaseData.title,
      totalAmount: purchaseData.totalAmount,
      installmentCount: count,
      monthlyAmount: isIndefinite ? purchaseData.totalAmount : undefined,
      isIndefinite,
      isInterrupted: false,
      startMonth: purchaseData.startMonth,
      cardId: purchaseData.cardId,
      cardName,
      categoryId: purchaseData.categoryId,
      categoryName: purchaseData.categoryName,
      status: 'ACTIVE',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (isDemoUser) {
      const purchaseId = `demo-inst-${Date.now()}`;
      const newPurchase: InstallmentPurchase = { id: purchaseId, ...masterPurchaseData };
      
      const installments = generateInstallmentsPlan(
        purchaseData.title,
        purchaseData.totalAmount,
        count,
        purchaseData.startMonth,
        purchaseData.categoryId,
        purchaseData.categoryName,
        purchaseData.cardId,
        purchaseId,
        currentUser.uid,
        purchaseData.defaultDay || 10,
        isIndefinite,
        cardName
      );

      const demoExpenseItems: Expense[] = installments.map((inst, idx) => ({
        id: `demo-inst-exp-${purchaseId}-${idx}`,
        ...inst,
        createdAt: nowIso,
        updatedAt: nowIso,
      }));

      setInstallmentPurchases((prev) => [newPurchase, ...prev]);
      setExpenses((prev) => [...prev, ...demoExpenseItems]);
      return purchaseId;
    }

    // Real Firestore batch creation
    const purchaseDocRef = doc(collection(db, 'installmentPurchases'));
    const purchaseId = purchaseDocRef.id;

    const installments = generateInstallmentsPlan(
      purchaseData.title,
      purchaseData.totalAmount,
      count,
      purchaseData.startMonth,
      purchaseData.categoryId,
      purchaseData.categoryName,
      purchaseData.cardId,
      purchaseId,
      currentUser.uid,
      purchaseData.defaultDay || 10,
      isIndefinite,
      cardName
    );

    const baseCreateTime = Date.now();
    const realExpenseItems: Expense[] = installments.map((item, idx) => {
      const expDoc = doc(collection(db, 'expenses'));
      const itemIso = new Date(baseCreateTime + idx).toISOString();
      return {
        id: expDoc.id,
        ...item,
        createdAt: itemIso,
        updatedAt: itemIso,
      };
    });

    const newPurchase: InstallmentPurchase = { id: purchaseId, ...masterPurchaseData };

    // Immediate optimistic local state update: append at the end of the queue
    setInstallmentPurchases((prev) => [newPurchase, ...prev.filter((p) => p.id !== purchaseId)]);
    setExpenses((prev) => [...prev, ...realExpenseItems]);

    // Commit all records to Firestore in a single batch
    try {
      const batch = writeBatch(db);
      batch.set(purchaseDocRef, sanitizeData({
        ...masterPurchaseData,
        serverCreatedAt: serverTimestamp(),
      }));

      for (const item of realExpenseItems) {
        batch.set(doc(db, 'expenses', item.id), sanitizeData({
          ...item,
          serverCreatedAt: serverTimestamp(),
        }));
      }

      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `installmentPurchases/${purchaseId}`);
    }

    return purchaseId;
  };

  const extendIndefinitePurchase = async (
    purchaseId: string,
    additionalMonths: 3 | 6,
    newMonthlyAmount?: number
  ): Promise<void> => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    if (isDataEntryBlocked) {
      throw new Error('Seu período de teste de 30 dias expirou.');
    }

    const purchase = installmentPurchases.find((p) => p.id === purchaseId);
    if (!purchase) throw new Error('Compra/Assinatura não encontrada');

    const linkedExpenses = expenses
      .filter((e) => e.installmentPurchaseId === purchaseId)
      .sort((a, b) => (a.referenceMonth || '').localeCompare(b.referenceMonth || ''));

    // Determine the last reference month and last installment number
    let lastMonth = purchase.startMonth;
    let lastNum = 0;
    let defaultDay = 10;
    const effectiveAmount =
      newMonthlyAmount && newMonthlyAmount > 0
        ? newMonthlyAmount
        : purchase.monthlyAmount || purchase.totalAmount || 0;

    if (linkedExpenses.length > 0) {
      const lastExp = linkedExpenses[linkedExpenses.length - 1];
      lastMonth =
        lastExp.referenceMonth ||
        (lastExp.date ? lastExp.date.substring(0, 7) : purchase.startMonth);
      lastNum = lastExp.installmentNumber || linkedExpenses.length;
      const dayFromDate = lastExp.date ? parseInt(lastExp.date.split('-')[2] || '10', 10) : 10;
      defaultDay = Math.min(28, Math.max(1, dayFromDate));
    }

    const nowIso = new Date().toISOString();
    const newExpenses: Expense[] = [];

    for (let i = 1; i <= additionalMonths; i++) {
      const nextMonth = getAdjacentMonth(lastMonth, i);
      const dayStr = String(defaultDay).padStart(2, '0');
      const dateStr = `${nextMonth}-${dayStr}`;
      const currentNum = lastNum + i;

      const effectiveMethod: PaymentMethod = isPixExpense({ cardName: purchase.cardName, cardId: purchase.cardId, categoryName: purchase.categoryName, categoryId: purchase.categoryId })
        ? 'PIX'
        : isBoletoExpense({ cardName: purchase.cardName, cardId: purchase.cardId, categoryName: purchase.categoryName, categoryId: purchase.categoryId })
        ? 'BOLETO'
        : isDebitExpense({ cardName: purchase.cardName, cardId: purchase.cardId, categoryName: purchase.categoryName, categoryId: purchase.categoryId })
        ? 'CARTAO_DEBITO'
        : isCashExpense({ cardName: purchase.cardName, cardId: purchase.cardId, categoryName: purchase.categoryName, categoryId: purchase.categoryId })
        ? 'DINHEIRO'
        : 'CARTAO_CREDITO';

      newExpenses.push({
        id: isDemoUser ? `demo-inst-exp-${purchaseId}-${currentNum}-${Date.now()}` : '',
        userId: currentUser.uid,
        description: `${purchase.title} (Mês ${currentNum} - Indeterminado)`,
        amount: effectiveAmount,
        date: dateStr,
        referenceMonth: nextMonth,
        categoryId: purchase.categoryId,
        categoryName: purchase.categoryName,
        paymentMethod: effectiveMethod,
        cardId: purchase.cardId,
        cardName: purchase.cardName,
        isInstallment: true,
        isIndefinite: true,
        installmentPurchaseId: purchaseId,
        installmentNumber: currentNum,
        totalInstallments: 0,
        status: 'PENDENTE',
        notes: `Prorrogação de assinatura contínua (+${additionalMonths} meses). Lançamento mês ${currentNum}.`,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    const updatedPurchaseCount = (purchase.installmentCount || linkedExpenses.length) + additionalMonths;
    const updatedPurchaseData: Partial<InstallmentPurchase> = {
      installmentCount: updatedPurchaseCount,
      monthlyAmount: effectiveAmount,
      status: 'ACTIVE',
      isInterrupted: false,
      updatedAt: nowIso,
    };

    if (isDemoUser) {
      setInstallmentPurchases((prev) =>
        prev.map((p) => (p.id === purchaseId ? { ...p, ...updatedPurchaseData } : p))
      );
      setExpenses((prev) => [...prev, ...newExpenses]);
      return;
    }

    const batch = writeBatch(db);
    batch.update(
      doc(db, 'installmentPurchases', purchaseId),
      sanitizeData({
        ...updatedPurchaseData,
        serverUpdatedAt: serverTimestamp(),
      })
    );

    const realExpenseItems: Expense[] = [];
    for (const exp of newExpenses) {
      const expDoc = doc(collection(db, 'expenses'));
      const realItem = { ...exp, id: expDoc.id };
      realExpenseItems.push(realItem);
      batch.set(
        expDoc,
        sanitizeData({
          ...realItem,
          serverCreatedAt: serverTimestamp(),
        })
      );
    }

    setInstallmentPurchases((prev) =>
      prev.map((p) => (p.id === purchaseId ? { ...p, ...updatedPurchaseData } : p))
    );
    setExpenses((prev) => [...prev, ...realExpenseItems]);

    await batch.commit();
  };

  const deleteInstallmentPurchase = async (purchaseId: string, deleteOnlyExpenseId?: string): Promise<void> => {
    if (deleteOnlyExpenseId) {
      // User chose to delete ONLY this specific installment expense
      await deleteExpense(deleteOnlyExpenseId);
      return;
    }

    // Collect all linked expense doc IDs from memory
    const docsToDelete = new Set<string>();
    expenses.filter((e) => e.installmentPurchaseId === purchaseId).forEach((e) => docsToDelete.add(e.id));
    const docIds = Array.from(docsToDelete);

    // Register all IDs as deleted so background sync never resurrects them
    registerDeletedIds([purchaseId, ...docIds]);

    // Immediately update local state for fast UI response
    setInstallmentPurchases((prev) => prev.filter((p) => p.id !== purchaseId));
    setExpenses((prev) => prev.filter((e) => e.installmentPurchaseId !== purchaseId));

    if (isDemoUser || !currentUser) return;

    const token = await getSafeUserToken(currentUser);
    const effectiveUserId = getEffectiveDatabaseUserId();

    // 1. Delete from PostgreSQL (this also cascade-deletes all linked expenses in PostgreSQL)
    try {
      await deleteEntityFromPostgres('installment_purchases', purchaseId, effectiveUserId, token);
      for (const expId of docIds) {
        await deleteEntityFromPostgres('expenses', expId, effectiveUserId, token);
      }
    } catch (pgErr) {
      console.warn('Aviso ao excluir parcelamento do PostgreSQL:', pgErr);
    }

    // 2. Delete from Firestore safely without breaking or rolling back UI
    try {
      try {
        const q = query(collection(db, 'expenses'), where('installmentPurchaseId', '==', purchaseId));
        const querySnapshot = await getDocs(q);
        querySnapshot.forEach((d) => docsToDelete.add(d.id));
      } catch (err) {
        console.warn('Aviso ao consultar despesas vinculadas no Firestore:', err);
      }

      for (const id of Array.from(docsToDelete)) {
        try {
          await deleteDoc(doc(db, 'expenses', id));
        } catch {}
      }

      try {
        await deleteDoc(doc(db, 'installmentPurchases', purchaseId));
      } catch {}
    } catch (err) {
      console.warn('Aviso ao excluir parcelamento do Firestore:', err);
    }
  };

  const interruptInstallmentPurchase = async (purchaseId: string, stopFromMonth?: string): Promise<void> => {
    const cutMonth = stopFromMonth || selectedMonth;
    const nowIso = new Date().toISOString();

    if (isDemoUser) {
      setInstallmentPurchases((prev) =>
        prev.map((p) =>
          p.id === purchaseId
            ? {
                ...p,
                status: 'INTERRUPTED',
                isInterrupted: true,
                interruptedMonth: cutMonth,
                interruptedAt: nowIso,
                updatedAt: nowIso,
              }
            : p
        )
      );
      // Remove all future pending installments after cutMonth
      setExpenses((prev) =>
        prev.filter((e) => !(e.installmentPurchaseId === purchaseId && e.referenceMonth > cutMonth && e.status === 'PENDENTE'))
      );
      return;
    }

    // Update purchase document
    await updateDoc(doc(db, 'installmentPurchases', purchaseId), sanitizeData({
      status: 'INTERRUPTED',
      isInterrupted: true,
      interruptedMonth: cutMonth,
      interruptedAt: nowIso,
      updatedAt: nowIso,
      serverUpdatedAt: serverTimestamp(),
    }));

    // Delete future pending expenses after cutMonth
    const linkedExpenses = expenses.filter(
      (e) => e.installmentPurchaseId === purchaseId && e.referenceMonth > cutMonth && e.status === 'PENDENTE'
    );
    if (linkedExpenses.length > 0) {
      const batch = writeBatch(db);
      for (const item of linkedExpenses) {
        batch.delete(doc(db, 'expenses', item.id));
      }
      await batch.commit();
    }
  };

  // Category CRUD
  const addCategory = async (data: Omit<Category, 'id' | 'userId'>): Promise<string> => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    const nowIso = new Date().toISOString();

    if (isDemoUser) {
      const newId = `demo-cat-${Date.now()}`;
      const newItem: Category = { ...data, id: newId, userId: currentUser.uid, createdAt: nowIso, updatedAt: nowIso };
      setCategories((prev) => [...prev, newItem]);
      return newId;
    }

    const docRef = await addDoc(collection(db, 'categories'), {
      ...data,
      userId: currentUser.uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return docRef.id;
  };

  const deleteCategory = async (id: string): Promise<void> => {
    if (isDemoUser) {
      setCategories((prev) => prev.filter((c) => c.id !== id));
      return;
    }
    await deleteDoc(doc(db, 'categories', id));
  };

  // User Settings
  const updateSettings = async (data: Partial<UserSettings>): Promise<void> => {
    if (!currentUser) return;
    const nowIso = new Date().toISOString();
    const newSettings: UserSettings = {
      ...(settings || {
        userId: currentUser.uid,
        theme: 'light',
        currency: 'BRL',
        alertThresholdPercentage: 80,
        emailNotifications: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      }),
      ...data,
      updatedAt: nowIso,
    };

    setSettings(newSettings);
    if (!isDemoUser) {
      await setDoc(doc(db, 'userSettings', currentUser.uid), newSettings, { merge: true });
    }
  };

  // Backup Export
  const exportBackupData = (): BackupData => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    return {
      version: '1.0.0',
      exportedAt: new Date().toISOString(),
      userId: currentUser.uid,
      userEmail: currentUser.email || undefined,
      salaries,
      incomes,
      expenses,
      creditCards,
      installmentPurchases,
      categories: categories.filter((c) => c.userId !== 'system'),
      settings: settings || undefined,
    };
  };

  // Backup Import with comprehensive validation
  const importBackupData = async (data: BackupData): Promise<{ success: boolean; message: string; count: number }> => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    if (!data || typeof data !== 'object') {
      throw new Error('Arquivo de backup inválido: formato corrompido.');
    }
    if (!Array.isArray(data.expenses) && !Array.isArray(data.salaries) && !Array.isArray(data.incomes)) {
      throw new Error('Arquivo de backup inválido: estrutura de registros ausente.');
    }

    const nowIso = new Date().toISOString();
    let totalRestored = 0;

    if (isDemoUser) {
      if (Array.isArray(data.salaries)) setSalaries(data.salaries.map((s) => ({ ...s, userId: currentUser.uid })));
      if (Array.isArray(data.incomes)) setIncomes(data.incomes.map((i) => ({ ...i, userId: currentUser.uid })));
      if (Array.isArray(data.expenses)) setExpenses(data.expenses.map((e) => ({ ...e, userId: currentUser.uid })));
      if (Array.isArray(data.creditCards)) setCreditCards(data.creditCards.map((c) => ({ ...c, userId: currentUser.uid })));
      if (Array.isArray(data.installmentPurchases)) setInstallmentPurchases(data.installmentPurchases.map((p) => ({ ...p, userId: currentUser.uid })));
      if (Array.isArray(data.categories)) {
        const nonSystem = data.categories.filter((c) => c.userId !== 'system').map((c) => ({ ...c, userId: currentUser.uid }));
        const systemDefaults = DEFAULT_CATEGORIES.map((c, i) => ({ id: `default-cat-${i}`, ...c }));
        setCategories([...systemDefaults, ...nonSystem]);
      }
      totalRestored = (data.salaries?.length || 0) + (data.incomes?.length || 0) + (data.expenses?.length || 0) + (data.creditCards?.length || 0);
      return { success: true, message: 'Backup restaurado com sucesso na sessão de demonstração!', count: totalRestored };
    }

    // Real Firestore batch restoration
    const batch = writeBatch(db);

    if (Array.isArray(data.salaries)) {
      for (const s of data.salaries) {
        const docRef = doc(collection(db, 'salaries'));
        batch.set(docRef, { ...s, userId: currentUser.uid, updatedAt: nowIso });
        totalRestored++;
      }
    }

    if (Array.isArray(data.incomes)) {
      for (const inc of data.incomes) {
        const docRef = doc(collection(db, 'incomes'));
        batch.set(docRef, { ...inc, userId: currentUser.uid, updatedAt: nowIso });
        totalRestored++;
      }
    }

    if (Array.isArray(data.expenses)) {
      for (const exp of data.expenses) {
        const docRef = doc(collection(db, 'expenses'));
        batch.set(docRef, { ...exp, userId: currentUser.uid, updatedAt: nowIso });
        totalRestored++;
      }
    }

    if (Array.isArray(data.creditCards)) {
      for (const card of data.creditCards) {
        const docRef = doc(collection(db, 'creditCards'));
        batch.set(docRef, { ...card, userId: currentUser.uid, updatedAt: nowIso });
        totalRestored++;
      }
    }

    if (Array.isArray(data.installmentPurchases)) {
      for (const p of data.installmentPurchases) {
        const docRef = doc(collection(db, 'installmentPurchases'));
        batch.set(docRef, { ...p, userId: currentUser.uid, updatedAt: nowIso });
        totalRestored++;
      }
    }

    await batch.commit();

    return {
      success: true,
      message: `Restauração concluída com sucesso! ${totalRestored} registros foram importados para sua conta.`,
      count: totalRestored,
    };
  };

  // Direct Excel / Spreadsheet Import with Automatic Future Entry Generation
  const importSpreadsheetData = async (
    items: ParsedSpreadsheetItem[]
  ): Promise<{
    success: boolean;
    expensesCount: number;
    installmentsCount: number;
    incomesCount: number;
    salariesCount: number;
    totalCreated: number;
    message: string;
  }> => {
    if (!currentUser) throw new Error('Usuário não autenticado');
    if (isDataEntryBlocked) {
      throw new Error('Seu período de teste expirou. Efetue o pagamento para liberar novos lançamentos.');
    }

    const validRows = items.filter((it) => it.isValid && it.amount > 0 && it.description);
    if (validRows.length === 0) {
      throw new Error('Nenhum registro válido encontrado para importação na planilha.');
    }

    const nowIso = new Date().toISOString();
    let expensesCount = 0;
    let installmentsCount = 0;
    let incomesCount = 0;
    let salariesCount = 0;
    let totalCreated = 0;

    // Track or create category and card lookups
    const existingCatMap = new Map<string, string>();
    categories.forEach((c) => existingCatMap.set(c.name.toLowerCase().trim(), c.id));

    const existingCardMap = new Map<string, string>();
    creditCards.forEach((c) => existingCardMap.set(c.name.toLowerCase().trim(), c.id));

    // Handle Demo Mode
    if (isDemoUser) {
      const newExpenses: Expense[] = [];
      const newPurchases: InstallmentPurchase[] = [];
      const newIncomes: ExtraIncome[] = [];
      const newSalaries: Salary[] = [];

      for (const row of validRows) {
        const catName = row.categoryName || 'Outros';
        let catId = existingCatMap.get(catName.toLowerCase().trim()) || 'cat-outros';

        if (row.type === 'EXPENSE') {
          const expId = `demo-exp-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
          newExpenses.push({
            id: expId,
            userId: currentUser.uid,
            description: row.description,
            amount: row.amount,
            referenceMonth: row.referenceMonth,
            date: row.date,
            categoryId: catId,
            categoryName: catName,
            paymentMethod: row.paymentMethod,
            cardName: row.cardName,
            status: row.isPaid ? 'PAGA' : 'PENDENTE',
            notes: row.notes,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
          expensesCount++;
          totalCreated++;
        } else if (row.type === 'INSTALLMENT') {
          const count = row.installmentCount && row.installmentCount > 1 ? row.installmentCount : 2;
          const purchaseId = `demo-inst-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
          const cardName = row.cardName || 'Cartão de Crédito';
          const cardId = existingCardMap.get(cardName.toLowerCase().trim()) || 'demo-card-default';

          const purchase: InstallmentPurchase = {
            id: purchaseId,
            userId: currentUser.uid,
            title: row.description,
            totalAmount: row.amount,
            installmentCount: count,
            isIndefinite: false,
            isInterrupted: false,
            startMonth: row.referenceMonth,
            cardId,
            cardName,
            categoryId: catId,
            categoryName: catName,
            status: 'ACTIVE',
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          newPurchases.push(purchase);
          installmentsCount++;

          const generated = generateInstallmentsPlan(
            row.description,
            row.amount,
            count,
            row.referenceMonth,
            catId,
            catName,
            cardId,
            purchaseId,
            currentUser.uid,
            parseInt(row.date.split('-')[2] || '10', 10),
            false,
            cardName
          );

          generated.forEach((genExp, gIdx) => {
            newExpenses.push({
              id: `demo-inst-exp-${purchaseId}-${gIdx}`,
              ...genExp,
              createdAt: nowIso,
              updatedAt: nowIso,
            });
            totalCreated++;
          });
        } else if (row.type === 'INCOME') {
          const incId = `demo-inc-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
          newIncomes.push({
            id: incId,
            userId: currentUser.uid,
            description: row.description,
            amount: row.amount,
            referenceMonth: row.referenceMonth,
            date: row.date,
            origin: row.categoryName || 'Planilha Excel',
            status: row.isPaid ? 'RECEIVED' : 'PENDING',
            notes: row.notes,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
          incomesCount++;
          totalCreated++;
        } else if (row.type === 'SALARY') {
          const salId = `demo-sal-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
          newSalaries.push({
            id: salId,
            userId: currentUser.uid,
            description: row.description,
            amount: row.amount,
            referenceMonth: row.referenceMonth,
            payDate: row.date,
            status: row.isPaid ? 'RECEIVED' : 'PENDING',
            isStandardDefault: false,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
          salariesCount++;
          totalCreated++;
        }
      }

      setExpenses((prev) => [...newExpenses, ...prev]);
      setInstallmentPurchases((prev) => [...newPurchases, ...prev]);
      setIncomes((prev) => [...newIncomes, ...prev]);
      setSalaries((prev) => [...newSalaries, ...prev]);

      return {
        success: true,
        expensesCount,
        installmentsCount,
        incomesCount,
        salariesCount,
        totalCreated,
        message: `${totalCreated} lançamentos importados com sucesso da planilha Excel!`,
      };
    }

    // Real Firestore Batch Execution
    let currentBatch = writeBatch(db);
    let opCount = 0;

    const commitBatchIfNeeded = async () => {
      if (opCount >= 300) {
        await currentBatch.commit();
        currentBatch = writeBatch(db);
        opCount = 0;
      }
    };

    const baseImportTime = Date.now();
    let importOrderOffset = 0;

    for (const row of validRows) {
      const itemTimestampIso = new Date(baseImportTime + importOrderOffset).toISOString();
      importOrderOffset++;
      const catName = row.categoryName || 'Outros';
      let catId = existingCatMap.get(catName.toLowerCase().trim());
      if (!catId) {
        catId = `cat_${catName.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
      }

      if (row.type === 'EXPENSE') {
        const expDocRef = doc(collection(db, 'expenses'));
        currentBatch.set(expDocRef, sanitizeData({
          userId: currentUser.uid,
          description: row.description,
          amount: row.amount,
          referenceMonth: row.referenceMonth,
          date: row.date,
          categoryId: catId,
          categoryName: catName,
          paymentMethod: row.paymentMethod,
          cardName: row.cardName || (row.paymentMethod === 'CARTAO_CREDITO' ? 'Cartão Principal' : undefined),
          status: row.isPaid ? 'PAGA' : 'PENDENTE',
          notes: row.notes,
          createdAt: itemTimestampIso,
          updatedAt: itemTimestampIso,
          serverCreatedAt: serverTimestamp(),
        }));
        opCount++;
        expensesCount++;
        totalCreated++;
        await commitBatchIfNeeded();
      } else if (row.type === 'INSTALLMENT') {
        const count = row.installmentCount && row.installmentCount > 1 ? row.installmentCount : 2;
        const purchaseDocRef = doc(collection(db, 'installmentPurchases'));
        const purchaseId = purchaseDocRef.id;
        const cardName = row.cardName || 'Cartão Principal';
        const cardId = existingCardMap.get(cardName.toLowerCase().trim()) || 'card-excel-import';

        currentBatch.set(purchaseDocRef, sanitizeData({
          userId: currentUser.uid,
          title: row.description,
          totalAmount: row.amount,
          installmentCount: count,
          isIndefinite: false,
          isInterrupted: false,
          startMonth: row.referenceMonth,
          cardId,
          cardName,
          categoryId: catId,
          categoryName: catName,
          status: 'ACTIVE',
          createdAt: itemTimestampIso,
          updatedAt: itemTimestampIso,
          serverCreatedAt: serverTimestamp(),
        }));
        opCount++;
        installmentsCount++;
        await commitBatchIfNeeded();

        // Generate all monthly occurrences
        const generated = generateInstallmentsPlan(
          row.description,
          row.amount,
          count,
          row.referenceMonth,
          catId,
          catName,
          cardId,
          purchaseId,
          currentUser.uid,
          parseInt(row.date.split('-')[2] || '10', 10),
          false,
          cardName
        );

        for (const genExp of generated) {
          const genTimestampIso = new Date(baseImportTime + importOrderOffset).toISOString();
          importOrderOffset++;
          const expDocRef = doc(collection(db, 'expenses'));
          currentBatch.set(expDocRef, sanitizeData({
            ...genExp,
            createdAt: genTimestampIso,
            updatedAt: genTimestampIso,
            serverCreatedAt: serverTimestamp(),
          }));
          opCount++;
          totalCreated++;
          await commitBatchIfNeeded();
        }
      } else if (row.type === 'INCOME') {
        const incDocRef = doc(collection(db, 'incomes'));
        currentBatch.set(incDocRef, sanitizeData({
          userId: currentUser.uid,
          description: row.description,
          amount: row.amount,
          referenceMonth: row.referenceMonth,
          date: row.date,
          origin: row.categoryName || 'Planilha Excel',
          status: row.isPaid ? 'RECEIVED' : 'PENDING',
          notes: row.notes,
          createdAt: nowIso,
          updatedAt: nowIso,
          serverCreatedAt: serverTimestamp(),
        }));
        opCount++;
        incomesCount++;
        totalCreated++;
        await commitBatchIfNeeded();
      } else if (row.type === 'SALARY') {
        const salDocRef = doc(collection(db, 'salaries'));
        currentBatch.set(salDocRef, sanitizeData({
          userId: currentUser.uid,
          description: row.description,
          amount: row.amount,
          referenceMonth: row.referenceMonth,
          payDate: row.date,
          status: row.isPaid ? 'RECEIVED' : 'PENDING',
          isStandardDefault: false,
          createdAt: nowIso,
          updatedAt: nowIso,
          serverCreatedAt: serverTimestamp(),
        }));
        opCount++;
        salariesCount++;
        totalCreated++;
        await commitBatchIfNeeded();
      }
    }

    if (opCount > 0) {
      await currentBatch.commit();
    }

    return {
      success: true,
      expensesCount,
      installmentsCount,
      incomesCount,
      salariesCount,
      totalCreated,
      message: `${totalCreated} lançamentos importados e gerados com sucesso no banco de dados!`,
    };
  };

  const loadSampleDemoData = async () => {
    if (!currentUser) return;
    seedDemoData(currentUser.uid);
  };

  const deleteAllDemoData = async (): Promise<{ success: boolean; count: number; message: string }> => {
    let deletedCount = 0;

    // 1. Limpar flags de demonstração do armazenamento local
    try {
      localStorage.removeItem('mcf_is_demo');
      localStorage.removeItem('mcf_demo_seeded');
    } catch {
      // ignore
    }

    // 2. Limpar dados fictícios em memória
    setSalaries((prev) => {
      const filtered = prev.filter((s) => !s.id.startsWith('demo') && !s.description?.toLowerCase().includes('teste'));
      deletedCount += prev.length - filtered.length;
      return filtered;
    });

    setIncomes((prev) => {
      const filtered = prev.filter((i) => !i.id.startsWith('demo') && !i.description?.toLowerCase().includes('teste') && i.amount !== 0.01);
      deletedCount += prev.length - filtered.length;
      return filtered;
    });

    setExpenses((prev) => {
      const filtered = prev.filter((e) => !e.id.startsWith('demo') && e.id !== 'exp-1' && !e.description?.toLowerCase().includes('teste'));
      deletedCount += prev.length - filtered.length;
      return filtered;
    });

    setCreditCards((prev) => {
      const filtered = prev.filter((c) => !c.id.startsWith('demo'));
      deletedCount += prev.length - filtered.length;
      return filtered;
    });

    setPaymentMethods((prev) => {
      const filtered = prev.filter((p) => !p.id.startsWith('demo'));
      deletedCount += prev.length - filtered.length;
      return filtered;
    });

    setInstallmentPurchases((prev) => {
      const filtered = prev.filter((p) => !p.id.startsWith('demo'));
      deletedCount += prev.length - filtered.length;
      return filtered;
    });

    // 3. Excluir documentos de teste remanescentes no Firestore
    try {
      const collectionsToCheck = ['expenses', 'incomes', 'salaries', 'creditCards', 'installmentPurchases'];
      for (const colName of collectionsToCheck) {
        const snap = await getDocs(collection(db, colName));
        for (const docSnap of snap.docs) {
          const data = docSnap.data();
          const desc = (data.description || data.title || data.observacao || '').toLowerCase();
          if (docSnap.id.startsWith('demo') || docSnap.id === 'exp-1' || desc.includes('teste') || data.amount === 0.01) {
            await deleteDoc(docSnap.ref);
            deletedCount++;
          }
        }
      }
    } catch (fsErr) {
      console.warn('Aviso ao limpar itens no Firestore:', fsErr);
    }

    // 4. Recarregar dados reais e limpos do PostgreSQL
    await refreshDataFromPostgres();

    return {
      success: true,
      count: deletedCount,
      message: 'Todos os dados fictícios e de demonstração foram excluídos com sucesso!',
    };
  };

  return (
    <FinanceContext.Provider
      value={{
        selectedMonth,
        setSelectedMonth,
        goToPreviousMonth,
        goToNextMonth,
        goToCurrentMonth,
        salaries,
        effectiveSalariesForMonth,
        incomes,
        effectiveIncomesForMonth,
        expenses,
        creditCards,
        paymentMethods,
        installmentPurchases,
        categories,
        settings,
        abatimentos,
        effectiveAbatimentosForMonth,
        monthSummary,
        cardLimitSummaries,
        monthInstallmentsAndSingleSummary,
        loading,
        error,
        addSalary,
        updateSalary,
        deleteSalary,
        toggleSalaryStatus,
        setDefaultSalary,
        addIncome,
        updateIncome,
        deleteIncome,
        toggleIncomeStatus,
        addAbatimento,
        deleteAbatimento,
        addExpense,
        updateExpense,
        deleteExpense,
        deleteMultipleExpenses,
        updateMultipleExpensesStatus,
        toggleExpenseStatus,
        addCreditCard,
        updateCreditCard,
        deleteCreditCard,
        addPaymentMethod,
        updatePaymentMethod,
        deletePaymentMethod,
        markAllCardExpensesStatus,
        markAllMethodExpensesStatus,
        createInstallmentPurchase,
        extendIndefinitePurchase,
        deleteInstallmentPurchase,
        interruptInstallmentPurchase,
        addCategory,
        deleteCategory,
        updateSettings,
        filters,
        setFilters,
        resetFilters,
        filteredExpenses,
        exportBackupData,
        importBackupData,
        importSpreadsheetData,
        loadSampleDemoData,
        seedDemoData: loadSampleDemoData,
        deleteAllDemoData,
        refreshDataFromPostgres,
      }}
    >
      {children}
    </FinanceContext.Provider>
  );
};

export const useFinance = () => {
  const context = useContext(FinanceContext);
  if (!context) {
    throw new Error('useFinance must be used within a FinanceProvider');
  }
  return context;
};
