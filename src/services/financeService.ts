import {
  collection, addDoc, updateDoc, deleteDoc, doc, getDoc, query, orderBy, getDocs, onSnapshot, Timestamp, where,
} from 'firebase/firestore';
import { db } from './firebase';
import { validateAndCleanFinance } from '../lib/dataValidator';


export interface FinanceRecord {
  id?: string;
  type: 'receita' | 'despesa';
  client?: string;
  description: string;
  amount: number;
  date: string;
  paidDate?: string;
  status: 'Pago' | 'Pendente' | 'Vencida' | 'Cancelado';
  source?: 'manual' | 'lead' | 'evento' | 'asaas';
  paymentMethod?: string;
  installments?: string;
  category?: string;
  eventType?: string;
  origemEventoId?: string;
  lastModifiedBy?: string;
  expenseType?: 'fixa' | 'variavel';
  recurrence?: 'mensal' | 'trimestral' | 'anual';
  dueDay?: number;
  parentId?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

const COLLECTION = 'transacoes';

const sortByDateDesc = (records: FinanceRecord[]): FinanceRecord[] =>
  records.sort((a, b) => {
    if (!a.date && !b.date) return 0;
    if (!a.date) return 1;
    if (!b.date) return -1;
    return new Date(b.date).getTime() - new Date(a.date).getTime();
  });

const mapTransacaoDoc = (d: { id: string; data: () => Record<string, unknown> }): FinanceRecord => ({
  id: d.id,
  ...d.data(),
}) as FinanceRecord;

export const subscribeTransactions = (callback: (records: FinanceRecord[]) => void): (() => void) => {
  const q = query(collection(db, COLLECTION), orderBy('date', 'desc'));
  const unsubscribe = onSnapshot(q, snapshot => {
    const records = snapshot.docs.map(mapTransacaoDoc);
    callback(sortByDateDesc(records));
  }, err => {
    console.error('[Firestore] Erro no listener de transações:', err);
  });
  return unsubscribe;
};

export const fetchTransactions = async (): Promise<FinanceRecord[]> => {
  const q = query(collection(db, COLLECTION), orderBy('date', 'desc'));
  const snapshot = await getDocs(q);
  return sortByDateDesc(snapshot.docs.map(mapTransacaoDoc));
};

export const addTransaction = async (record: Omit<FinanceRecord, 'id' | 'createdAt'>): Promise<string> => {
  try {
    const result = validateAndCleanFinance(record);
    if (!result.success) {
      const error = new Error('Validação falhou: ' + result.errors?.join(', '));
      console.error('[Firestore] Validação falhou ao criar transação:', error.message);
      throw error;
    }
    const docRef = await addDoc(collection(db, COLLECTION), {
      ...result.data,
      createdAt: Timestamp.now(),
    });
    console.log('[Firestore] Transação criada:', docRef.id);
    return docRef.id;
  } catch (err) {
    console.error('[Firestore] Erro ao criar transação:', err);
    throw err;
  }
};

const normalizeStatus = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  const status = value.trim().toLowerCase();
  if (status === 'pago') return 'Pago';
  if (status === 'pendente') return 'Pendente';
  if (status === 'vencida') return 'Vencida';
  if (status === 'cancelado' || status === 'cancelada') return 'Cancelado';
  return value;
};

const normalizeAmount = (value: unknown): unknown => {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string') return value;
  const clean = value.replace(/[^\d,.-]/g, '').trim();
  if (!clean) return value;
  if (clean.includes(',')) {
    return parseFloat(clean.replace(/\./g, '').replace(',', '.')) || 0;
  }
  const parts = clean.split('.');
  if (parts.length > 2) return parseFloat(parts.join('')) || 0;
  if (parts.length === 2 && parts[1].length === 3 && /^\d{1,3}$/.test(parts[0])) {
    return parseFloat(parts.join('')) || 0;
  }
  return parseFloat(clean) || 0;
};

const normalizeFinanceRecord = (record: Record<string, unknown>): Record<string, unknown> => ({
  ...record,
  type: typeof record.type === 'string' ? record.type.trim().toLowerCase() : record.type,
  status: normalizeStatus(record.status),
  amount: normalizeAmount(record.amount),
  source: typeof record.source === 'string' ? record.source.trim().toLowerCase() : record.source,
  expenseType: typeof record.expenseType === 'string' ? record.expenseType.trim().toLowerCase() : record.expenseType,
  recurrence: typeof record.recurrence === 'string' ? record.recurrence.trim().toLowerCase() : record.recurrence,
});

export const updateTransaction = async (id: string, fields: Partial<FinanceRecord>): Promise<void> => {
  try {
    const docRef = doc(db, COLLECTION, id);
    const snapshot = await getDoc(docRef);
    if (!snapshot.exists()) {
      const error = new Error('Transação não encontrada: ' + id);
      console.error('[Firestore] Erro ao atualizar transação:', error.message);
      throw error;
    }

    // O validador exige type/description/amount/date/status. Como a edição
    // envia apenas os campos alterados, mesclamos com o documento atual para
    // validar o registro completo (e não sobrescrever campos não enviados).
    const existing = normalizeFinanceRecord(snapshot.data() as Record<string, unknown>);
    const definedFields = Object.fromEntries(
      Object.entries(fields).filter(([, value]) => value !== undefined)
    ) as Partial<FinanceRecord>;
    const merged = normalizeFinanceRecord({ ...existing, ...definedFields, id });
    const result = validateAndCleanFinance(merged);
    if (!result.success) {
      console.error('[Firestore] Validação falhou ao atualizar transação:', {
        id,
        camposInvalidos: result.errors,
        camposEnviados: definedFields,
        registroCompleto: merged,
      });
      const error = new Error('Validação falhou: ' + result.errors?.join(', '));
      throw error;
    }

    const data = { ...result.data } as Record<string, unknown>;
    delete data.id;
    delete data.createdAt;
    delete data.updatedAt;

    // O validador omite campos opcionais vazios. Quando o usuário limpou um
    // campo ('') ou removeu um vínculo (null), gravamos o valor explicitamente
    // para apagar o dado antigo no Firestore.
    Object.entries(definedFields).forEach(([key, value]) => {
      if ((value === '' || value === null) && !(key in data)) data[key] = value;
    });

    await updateDoc(docRef, { ...data, updatedAt: Timestamp.now() });
    console.log('[Firestore] Transação atualizada:', id);
  } catch (err) {
    console.error('[Firestore] Erro ao atualizar transação:', id, err);
    throw err;
  }
};

export const deleteTransaction = async (id: string): Promise<void> => {
  try {
    await deleteDoc(doc(db, COLLECTION, id));
    console.log('[Firestore] Transação excluída:', id);
  } catch (err) {
    console.error('[Firestore] Erro ao excluir transação:', id, err);
    throw err;
  }
};

export const getTransactionByEventId = async (eventId: string): Promise<FinanceRecord | null> => {
  const q = query(collection(db, COLLECTION), where('origemEventoId', '==', eventId));
  const snapshot = await getDocs(q);
  if (snapshot.empty) return null;
  const data = snapshot.docs[0].data();
  return { id: snapshot.docs[0].id, ...data } as FinanceRecord;
};


