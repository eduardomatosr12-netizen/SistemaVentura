import {
  collection, addDoc, updateDoc, deleteDoc, doc, getDoc,
  query, where, orderBy, onSnapshot, Timestamp,
} from 'firebase/firestore';
import { db } from './firebase';
import type { EventExpense } from '../types/crm';
import { validateAndCleanEventExpense } from '../lib/dataValidator';

const COLLECTION = 'event_expenses';

export interface EventExpenseRecord extends EventExpense {
  eventId: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export const subscribeEventExpenses = (
  eventId: string,
  callback: (expenses: EventExpenseRecord[]) => void
) => {
  const q = query(
    collection(db, COLLECTION),
    where('eventId', '==', eventId),
    orderBy('createdAt', 'asc')
  );
  return onSnapshot(q, (snapshot) => {
    const list = snapshot.docs.map(doc => ({
      ...doc.data() as EventExpenseRecord,
      id: doc.id,
    }));
    callback(list);
  }, (err) => {
    console.error('[EventExpenses] Erro no listener:', err);
  });
};

export const addEventExpense = async (
  eventId: string,
  expense: Omit<EventExpense, 'id' | 'financeiroId'>
): Promise<string> => {
  const result = validateAndCleanEventExpense({
    ...expense,
    eventId,
  });
  if (!result.success) {
    const error = new Error('Validação falhou: ' + result.errors?.join(', '));
    console.error('[EventExpenses] Validação falhou ao criar despesa:', error.message);
    throw error;
  }
  const docRef = await addDoc(collection(db, COLLECTION), {
    ...result.data,
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
  });
  return docRef.id;
};

export const updateEventExpense = async (
  expenseId: string,
  data: Partial<EventExpenseRecord>
) => {
  const docRef = doc(db, COLLECTION, expenseId);
  const snapshot = await getDoc(docRef);
  if (!snapshot.exists()) {
    const error = new Error('Despesa não encontrada: ' + expenseId);
    console.error('[EventExpenses] Erro ao atualizar despesa:', error.message);
    throw error;
  }

  // updateEventExpense recebe apenas os campos alterados (ex.: status). O
  // validador exige o registro completo, então mesclamos com o documento atual.
  const existing = snapshot.data() as Partial<EventExpenseRecord>;
  const definedFields = Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined)
  ) as Partial<EventExpenseRecord>;
  const result = validateAndCleanEventExpense({ ...existing, ...definedFields, id: expenseId });
  if (!result.success) {
    console.error('[EventExpenses] Validação falhou ao atualizar despesa:', {
      id: expenseId,
      camposInvalidos: result.errors,
      camposEnviados: definedFields,
      registroCompleto: { ...existing, ...definedFields, id: expenseId },
    });
    const error = new Error('Validação falhou: ' + result.errors?.join(', '));
    throw error;
  }
  const dataObj = { ...result.data } as Record<string, unknown>;
  delete dataObj.id;
  delete dataObj.createdAt;
  delete dataObj.updatedAt;
  Object.entries(definedFields).forEach(([key, value]) => {
    if ((value === '' || value === null) && !(key in dataObj)) dataObj[key] = value;
  });
  await updateDoc(docRef, {
    ...dataObj,
    updatedAt: Timestamp.now(),
  });
};

export const deleteEventExpense = async (expenseId: string) => {
  await deleteDoc(doc(db, COLLECTION, expenseId));
};

export const setExpenseFinanceiroId = async (
  expenseId: string,
  financeiroId: string
) => {
  await updateDoc(doc(db, COLLECTION, expenseId), {
    financeiroId,
    updatedAt: Timestamp.now(),
  });
};
