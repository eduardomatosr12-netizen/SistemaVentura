import { useState, useMemo, useRef, useEffect } from 'react';
import { useScrollLock } from '../../hooks/useScrollLock';
import { Calendar, UserPlus, ArrowRight, CheckSquare, Activity, AlertCircle, LayoutDashboard, X, ChevronLeft, ChevronRight, ChevronDown, Search, User, Phone, CalendarDays, Clock, Plus, Trash2, MapPin, Pencil, FileText, MessageCircle, Lock, Package, History, BadgeDollarSign, Flag } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, ResponsiveContainer, Cell, LabelList, CartesianGrid, Tooltip } from 'recharts';
import { ChartTooltipContent } from '../../components/charts';
import { useCRM } from '../../contexts/CRMContext';
import type { CalendarEvent, Lead, OrcamentoItem } from '../../types/crm';
import { formatCurrency, generatePDF, generateContractPDF, formatEventDateRange, isSingleDayEvent, EVENT_TYPES, type ContractData } from '../../lib/crmHelpers';
import { eventTypeLabel } from '../../lib/eventTypeLabel';
import { useActivityLogs } from '../../contexts/ActivityContext';
import { generateUUID } from '../../lib/uuid';
import { subscribeEventStock, addEventStockItem, EVENT_STOCK_CATEGORIES, type EventStockItem } from '../../services/eventStockService';
import { addTransaction } from '../../services/financeService';
import { generateWhatsAppLink } from '../../lib/whatsapp';
import DespesasDoEvento from '../../components/DespesasDoEvento';
import EmissaoContrato from '../../components/EmissaoContrato';
import EstoqueDeEventos from '../../components/EstoqueDeEventos';

const ACTION_ICONS: Record<string, LucideIcon> = {
  lead_criado: UserPlus,
  lead_movido: ArrowRight,
  lead_atualizado: ArrowRight,
  tarefa_concluida: CheckSquare,
};

const formatRelativeTime = (timestamp: string): string => {
  if (!timestamp || typeof timestamp !== 'string') return '';
  const date = new Date(timestamp);
  if (isNaN(date.getTime())) return '';
  const now = new Date();
  const diff = Math.floor((now.getTime() - date.getTime()) / 60000);
  if (diff < 1) return 'agora';
  if (diff < 60) return `${diff}min`;
  if (diff < 1440) return `${Math.floor(diff / 60)}h`;
  return `${Math.floor(diff / 1440)}d`;
};

const sanitizeDescription = (desc: string | null | undefined): string => {
  if (!desc || typeof desc !== 'string') return '';
  return desc.trim().slice(0, 500);
};

const ErrorBanner = ({ message, className = '' }: { message: string; className?: string }) => (
  <div className={`px-4 py-3 bg-red-900/20 border border-red-900/40 rounded-lg ${className}`}>
    <p className="text-[11px] text-red-400 font-bold">{message}</p>
  </div>
);

const statusLabel: Record<string, string> = {
  orcamento: 'Orçamento',
  orcamento_cancelado: 'Orçamento Cancelado',
  evento_confirmado: 'Evento Confirmado',
  evento_concluido: 'Evento Concluído',
};

const getStatusColor = (status?: string) => {
  switch (status) {
    case 'evento_confirmado': return '#3b82f6';
    case 'orcamento': return '#eab308';
    case 'orcamento_cancelado': return '#ef4444';
    case 'evento_concluido': return '#22c55e';
    default: return '#6b7280';
  }
};

const statusBg: Record<string, string> = {
  orcamento: 'bg-[#eab308]',
  orcamento_cancelado: 'bg-[#ef4444]',
  evento_confirmado: 'bg-[#3b82f6]',
  evento_concluido: 'bg-[#22c55e]',
};

const CRMDashboard = () => {
  const { events, addEvent, updateEvent, deleteEvent, saveContractClient } = useCRM();
  const { activityLogs } = useActivityLogs();
  const [selectedDayEvents, setSelectedDayEvents] = useState<CalendarEvent[] | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [viewYear, setViewYear] = useState(new Date().getFullYear());
  const [viewMonth, setViewMonth] = useState(new Date().getMonth());
  const [activeTab, setActiveTab] = useState<'calendario' | 'eventos' | 'orcamentos' | 'estoque'>('calendario');
  const [eventPage, setEventPage] = useState(0);
  const [orcPage, setOrcPage] = useState(0);
  const ROWS_PER_PAGE = 15;
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [abaAtiva, setAbaAtiva] = useState<'evento' | 'despesas' | 'contrato'>('evento');
  const [isSavingContract, setIsSavingContract] = useState(false);

  useScrollLock(!!selectedDayEvents || isCreateOpen);

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3000);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Create modal state
  const [, setCreateDate] = useState('');
  const [formData, setFormData] = useState({
    name: '', whatsapp: '',
    // Dados do contratante (PF ou PJ) — só existem a partir da emissão do contrato.
    cpf: '', rg: '', personType: 'pf' as 'pf' | 'pj', cnpj: '', stateRegistration: '',
    clientAddress: '', clientGender: '' as 'F' | 'M' | '',
    eventType: '', date: '', dateEnd: '', time: '', city: '', local: '', observacao: '',
    outroEventoType: '',
    status: 'orcamento' as CalendarEvent['status'],
    orcamentoItems: [] as OrcamentoItem[], desconto: 0, valor: 0,
    contractServices: [] as string[],
    downPayment: 50,
    downPaymentType: 'percent' as 'percent' | 'fixed',
  });
  const [editingEventId, setEditingEventId] = useState<string | null>(null);

  const handleRemoveItem = (id: string) => {
    setFormData(prev => {
      const updated = prev.orcamentoItems.filter(i => i.id !== id);
      return { ...prev, orcamentoItems: updated, valor: calcItemsTotal(updated) };
    });
  };

  // Custom dropdown state
  const [eventTypeOpen, setEventTypeOpen] = useState(false);
  const eventTypeRef = useRef<HTMLDivElement>(null);

  // Itens do orçamento (Estoque de Eventos — lista limpa para o cliente)
  const [orcamentoItems, setOrcamentoItems] = useState<EventStockItem[]>([]);
  const [orcSearch, setOrcSearch] = useState('');
  const [orcSearchOpen, setOrcSearchOpen] = useState(false);
  const [showCreateItemForm, setShowCreateItemForm] = useState(false);
  const [newItemForm, setNewItemForm] = useState<{ name: string; category: string; observacao: string }>({
    name: '',
    category: EVENT_STOCK_CATEGORIES[0],
    observacao: '',
  });
  const orcSearchRef = useRef<HTMLDivElement>(null);

  const filteredOrcItems = useMemo(() => {
    if (!orcSearch.trim()) return orcamentoItems.slice(0, 40);
    const q = orcSearch.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return orcamentoItems.filter(i =>
      i.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(q)
    ).slice(0, 40);
  }, [orcamentoItems, orcSearch]);

  const [pendingItem, setPendingItem] = useState<EventStockItem | null>(null);
  const [pendingItemValue, setPendingItemValue] = useState('');

  const handleSelectItem = (prod: EventStockItem) => {
    setPendingItem(prod);
    setPendingItemValue('');
    setOrcSearchOpen(false);
  };

  const calcItemsTotal = (items: OrcamentoItem[]) =>
    items.reduce((sum, item) => sum + (item.valorUnit || 0) * item.qtdAtual, 0);

  const handleConfirmAddItem = () => {
    if (!pendingItem) return;
    const valor = parseFloat(pendingItemValue) || 0;
    const newItem: OrcamentoItem = {
      id: generateUUID(),
      item: pendingItem.name,
      qtdAtual: 1,
      valorUnit: valor,
      semPreco: valor <= 0,
      eventStockId: pendingItem.id,
    };
    setFormData(prev => {
      const updated = [...prev.orcamentoItems, newItem];
      return { ...prev, orcamentoItems: updated, valor: calcItemsTotal(updated) };
    });
    setPendingItem(null);
    setPendingItemValue('');
    setOrcSearch('');
  };

  const handleCancelAddItem = () => {
    setPendingItem(null);
    setPendingItemValue('');
  };

  const handleUpdateItemValor = (itemId: string, newValor: number) => {
    setFormData(prev => {
      const updated = prev.orcamentoItems.map(item =>
        item.id === itemId ? { ...item, valorUnit: newValor, semPreco: newValor <= 0 } : item
      );
      return { ...prev, orcamentoItems: updated, valor: calcItemsTotal(updated) };
    });
  };

  const handleCreateEventItem = async () => {
    const name = newItemForm.name.trim();
    if (!name) return;
    try {
      const newId = generateUUID();
      await addEventStockItem({
        name,
        category: newItemForm.category,
        observacao: newItemForm.observacao.trim(),
      });
      setFormData(prev => ({
        ...prev,
        orcamentoItems: [...prev.orcamentoItems, { id: newId, item: name, qtdAtual: 1, valorUnit: 0, semPreco: true }],
      }));
      setNewItemForm({ name: '', category: EVENT_STOCK_CATEGORIES[0], observacao: '' });
      setShowCreateItemForm(false);
      setOrcSearch('');
      setOrcSearchOpen(false);
    } catch (err) {
      console.error('[Painel] Erro ao criar item de evento:', err);
    }
  };

  const total = useMemo(() => Math.max(0, (formData.valor || 0) - formData.desconto), [formData.valor, formData.desconto]);

  // Sem status - todos geram orçamento
  const isContrato = false;

  const contractData = useMemo<ContractData>(() => {
    const effectiveEventType = formData.eventType === 'Outros' && formData.outroEventoType?.trim()
      ? formData.outroEventoType.trim()
      : formData.eventType;

    return {
      clientName: formData.name || '',
      whatsapp: formData.whatsapp || '',
      cpf: formData.cpf || '',
      rg: formData.rg || '',
      personType: formData.personType,
      cnpj: formData.cnpj || '',
      stateRegistration: formData.stateRegistration || '',
      clientAddress: formData.clientAddress || undefined,
      clientGender: formData.clientGender,
      eventType: effectiveEventType || '',
      date: formData.date || '',
      dateEnd: formData.dateEnd || undefined,
      time: formData.time || undefined,
      city: formData.city || '',
      venue: formData.local || undefined,
      notes: formData.observacao || '',
      items: formData.orcamentoItems || [],
      grossTotal: formData.valor,
      discount: formData.desconto,
      services: formData.contractServices,
      downPayment: formData.downPayment,
      downPaymentType: formData.downPaymentType,
    };
  }, [formData]);

  const handleExportPDF = () => {
    const effectiveEventType = formData.eventType === 'Outros' && formData.outroEventoType?.trim()
      ? formData.outroEventoType.trim()
      : formData.eventType;

    if (isContrato) {
      generateContractPDF(contractData);
      return;
    }

    const leadData: Lead = {
      id: '',
      name: formData.name || 'Orçamento',
      niche: effectiveEventType || '',
      whatsapp: formData.whatsapp || '',
      email: '',
      instagram: '',
      stage: 'Novos Orçamentos',
      firstContact: formData.date || '',
      closingDate: '',
      followUpReminder: '',
      address: formData.city || '',
      notes: formData.observacao || '',
      value: total.toString(),
      items: formData.orcamentoItems || [],
    };

    generatePDF(leadData, formData.desconto > 0 ? { type: 'fixed', value: formData.desconto } : undefined, formData.valor, formData.dateEnd);
  };

  const handleSendWhatsApp = () => {
    if (!formData.whatsapp) return;
    const dataEvento = formatEventDateRange(formData.date, formData.dateEnd);
    const doc = isContrato ? 'contrato' : 'orçamento';
    const msg = `Olá ${formData.name || ''}! Segue o seu ${doc} em PDF.\n\nData do evento: ${dataEvento}`;
    window.open(generateWhatsAppLink(formData.whatsapp, msg), '_blank');
  };

  const handleDeleteEvent = () => {
    if (!editingEventId) return;
    if (!confirm('Tem certeza que deseja excluir este evento?')) return;
    deleteEvent(editingEventId);
    setEditingEventId(null);
    setIsCreateOpen(false);
  };

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (eventTypeRef.current && !eventTypeRef.current.contains(target)) {
        setEventTypeOpen(false);
      }
      if (orcSearchRef.current && !orcSearchRef.current.contains(target)) {
        setOrcSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, []);

  useEffect(() => {
    const unsub = subscribeEventStock(items => {
      setOrcamentoItems(items);
    });
    return unsub;
  }, []);

  const openCreateModal = (dateStr: string) => {
    setEditingEventId(null);
    setCreateDate(dateStr);
    setFormData(prev => ({ ...prev, date: dateStr, dateEnd: '', eventType: '', city: '', local: '', cpf: '', rg: '', personType: 'pf', cnpj: '', stateRegistration: '', clientAddress: '', clientGender: '', observacao: '', outroEventoType: '', status: 'orcamento', orcamentoItems: [], desconto: 0, valor: 0, contractServices: [] }));
    setOrcSearch('');
    setOrcSearchOpen(false);
    setShowCreateItemForm(false);
    setAbaAtiva('evento');
    setIsCreateOpen(true);
  };

  // A emissão do contrato é o único momento em que o cliente é gravado na sessão
  // "Clientes". Até lá ele existe somente no calendário.
  const handleSaveContractData = async () => {
    if (!editingEventId) return;
    const eventId = editingEventId;
    setIsSavingContract(true);
    setSubmitError(null);
    try {
      const eventType = formData.eventType === 'Outros' && formData.outroEventoType?.trim()
        ? formData.outroEventoType.trim()
        : formData.eventType;

      const isPj = formData.personType === 'pj';
      // Só os campos do tipo escolhido são gravados, para não deixar dados
      // de CPF e CNPJ misturados no mesmo contratante.
      const documentFields = isPj
        ? {
            clientCpf: '',
            clientRg: '',
            clientGender: '',
            clientCnpj: formData.cnpj,
            clientStateRegistration: formData.stateRegistration,
          }
        : {
            clientCpf: formData.cpf,
            clientRg: formData.rg,
            clientGender: formData.clientGender,
            clientCnpj: '',
            clientStateRegistration: '',
          };

      const eventFieldsToSave: Partial<CalendarEvent> = {
        ...documentFields,
        clientPersonType: formData.personType,
        clientAddress: formData.clientAddress,
        contractServices: formData.contractServices,
      };
      // Garante que os campos obrigatórios do evento (title/date/client)
      // sempre cheguem preenchidos na validação, mesmo em eventos antigos
      // que não os tenham gravados.
      if (formData.name.trim()) {
        eventFieldsToSave.client = formData.name.trim();
        eventFieldsToSave.title = eventType
          ? `${eventType} - ${formData.name.trim()}`
          : formData.name.trim();
      }
      if (formData.whatsapp.trim()) eventFieldsToSave.clientPhone = formData.whatsapp.trim();
      if (formData.date) eventFieldsToSave.date = formData.date;

      await updateEvent(eventId, eventFieldsToSave);

      // Montado a partir do formulário (e não do snapshot) para funcionar logo
      // após criar o rascunho do evento.
      const clientId = await saveContractClient({
        id: eventId,
        client: formData.name || 'Cliente',
        clientPhone: formData.whatsapp || '',
        eventType,
        date: formData.date,
        city: formData.city,
        description: formData.observacao,
        items: formData.orcamentoItems,
        valorTotal: total,
        desconto: formData.desconto,
        clientCpf: isPj ? '' : formData.cpf,
        clientRg: isPj ? '' : formData.rg,
        personType: formData.personType,
        cnpj: isPj ? formData.cnpj : '',
        stateRegistration: isPj ? formData.stateRegistration : '',
        clientAddress: formData.clientAddress,
        clientGender: isPj ? '' : formData.clientGender,
      }, { contractServices: formData.contractServices });

      await updateEvent(eventId, { clientId });

      showToast('Contrato salvo — cliente adicionado à sessão Clientes');
    } catch (err) {
      console.error('[Painel] Erro ao salvar dados do contrato:', err);
      setSubmitError('Erro ao salvar os dados do contrato. Tente novamente.');
    } finally {
      setIsSavingContract(false);
    }
  };

  // Abas de Despesas e Contrato dependem do ID do evento: cria o rascunho se ainda não existir.
  const openLinkedTab = async (target: 'despesas' | 'contrato') => {
    if (editingEventId) {
      // Carrega da orçamento salvo os dados do cliente (nome/WhatsApp) para
      // a aba aberta, caso ainda não estejam no state.
      const current = events.find(e => e.id === editingEventId);
      if (current) {
        setFormData(prev => ({
          ...prev,
          name: prev.name && prev.name.trim() ? prev.name : (current.client || ''),
          whatsapp: prev.whatsapp && prev.whatsapp.trim() ? prev.whatsapp : (current.clientPhone || ''),
        }));
      }
      setAbaAtiva(target);
      return;
    }
    const effectiveEventType = formData.eventType === 'Outros' && formData.outroEventoType?.trim()
      ? formData.outroEventoType.trim()
      : formData.eventType;
    try {
      const newId = await addEvent({
        title: effectiveEventType ? `${effectiveEventType} - ${(formData.name || 'Novo Orçamento')}` : (formData.name || 'Novo Orçamento'),
        client: formData.name || '',
        clientPhone: formData.whatsapp || '',
        eventType: effectiveEventType || '',
        date: formData.date || '',
        time: formData.time || '',
        city: formData.city || '',
        description: formData.observacao || '',
        status: formData.status || 'orcamento',
      });
      if (newId) {
        setEditingEventId(newId);
        setAbaAtiva(target);
      } else {
        setSubmitError('Erro ao criar rascunho do evento.');
      }
    } catch (err) {
      console.error('[Painel] Erro ao criar rascunho:', err);
      setSubmitError('Erro ao criar rascunho. Tente novamente.');
    }
  };

  const handleEditEvent = (event: CalendarEvent) => {
    const predefinedTypes = ['Aniver', 'Casam', 'Corporativo', 'Privado', 'Outros'];
    const eventTypeValue = event.eventType || '';
    const isCustomType = eventTypeValue && !predefinedTypes.includes(eventTypeValue);
    setEditingEventId(event.id);
    setCreateDate(event.date || '');
    setFormData({
      name: event.client || '',
      whatsapp: event.clientPhone || '',
      cpf: event.clientCpf || '',
      rg: event.clientRg || '',
      personType: event.clientPersonType || (event.clientCnpj ? 'pj' : 'pf'),
      cnpj: event.clientCnpj || '',
      stateRegistration: event.clientStateRegistration || '',
      clientAddress: event.clientAddress || '',
      clientGender: event.clientGender || '',
      eventType: isCustomType ? 'Outros' : eventTypeValue,
      date: event.date || '',
      dateEnd: event.dateEnd || '',
      time: event.time || '',
      city: event.city || '',
      local: event.local || '',
      observacao: event.description || '',
      outroEventoType: isCustomType ? eventTypeValue : '',
      status: event.status || 'orcamento',
      orcamentoItems: (event.items as OrcamentoItem[]) || [],
      desconto: event.desconto || 0,
      valor: (event.valorTotal || 0) + (event.desconto || 0),
      contractServices: event.contractServices || [],
      downPayment: 50,
      downPaymentType: 'percent',
    });
    setOrcSearch('');

    setOrcSearchOpen(false);
    setAbaAtiva('evento');
    setIsCreateOpen(true);
    setSelectedDayEvents(null);
    setSelectedDate(null);
  };

  const [submitError, setSubmitError] = useState<string | null>(null);

const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    const effectiveEventType = formData.eventType === 'Outros' && formData.outroEventoType?.trim()
      ? formData.outroEventoType.trim()
      : formData.eventType;
    try {
      if (editingEventId) {
        // A aba Orçamento só mexe em dados do evento: os campos de contrato
        // (CPF/RG/endereço/sexo) são omitidos para não sobrescrever o que foi
        // salvo na aba de emissão do contrato.
        const eventFields: Partial<CalendarEvent> = {
          title: effectiveEventType ? `${effectiveEventType} - ${formData.name}` : formData.name,
          client: formData.name,
          clientPhone: formData.whatsapp,
          eventType: effectiveEventType,
          date: formData.date,
          dateEnd: formData.dateEnd || '',
          time: formData.time,
          city: formData.city,
          local: formData.local,
          description: formData.observacao,
          status: formData.status || 'orcamento',
          valorTotal: total,
          desconto: formData.desconto,
          items: formData.orcamentoItems,
        };

        await updateEvent(editingEventId, eventFields);
        setEditingEventId(null);
      } else {
        // Orçamento não cria cliente: o registro nasce apenas como evento do
        // calendário. O cliente entra na sessão "Clientes" quando o contrato é salvo.
        const newEventId = await addEvent({
          title: effectiveEventType ? `${effectiveEventType} - ${formData.name}` : formData.name,
          client: formData.name,
          clientPhone: formData.whatsapp,
          eventType: effectiveEventType,
          date: formData.date,
          dateEnd: formData.dateEnd || '',
          time: formData.time,
          city: formData.city,
          local: formData.local,
          description: formData.observacao,
          status: formData.status || 'orcamento',
          valorTotal: total,
          desconto: formData.desconto,
          items: formData.orcamentoItems,
        });
        if (newEventId) {
          await addTransaction({
            client: formData.name,
            description: `Evento: ${effectiveEventType || 'Evento'} - ${formData.name}${formData.observacao ? ' • ' + formData.observacao : ''}`,
            amount: total,
            date: formData.date || new Date().toISOString().split('T')[0],
            status: 'Pendente',
            type: 'receita',
            source: 'evento',
          });
        }
      }
      setIsCreateOpen(false);
    } catch (err) {
      console.error('[Painel] Erro ao salvar:', err);
      setSubmitError('Erro ao salvar. Verifique sua conexão e tente novamente.');
    }
  };

  const safeEvents = useMemo(() => (Array.isArray(events) ? events : []), [events]);
  const today = new Date();

  const eventCountsByStatus = useMemo(() => {
    const counts: Record<string, number> = {
      evento_confirmado: 0,
      orcamento: 0,
      orcamento_cancelado: 0,
      evento_concluido: 0,
    };
    safeEvents.forEach(event => {
      if (!event.date) return;
      const d = new Date(event.date + 'T12:00:00');
      if (isNaN(d.getTime())) return;
      if (d.getMonth() !== viewMonth || d.getFullYear() !== viewYear) return;
      const status = event.status || 'orcamento';
      if (status in counts) counts[status]++;
    });
    return [
      { name: 'Evento Confirmado', value: counts.evento_confirmado, color: '#3b82f6' },
      { name: 'Orçamento', value: counts.orcamento, color: '#eab308' },
      { name: 'Orçamento Cancelado', value: counts.orcamento_cancelado, color: '#ef4444' },
      { name: 'Evento Concluído', value: counts.evento_concluido, color: '#22c55e' },
    ];
  }, [safeEvents, viewMonth, viewYear]);

  const displayLogs = useMemo(() => {
    return activityLogs.slice(0, 10).filter(log => log?.id && log?.acao);
  }, [activityLogs]);

  type DayOccurrence = {
    event: CalendarEvent;
    type: 'evento';
  };

  const getOccurrencesForDay = (day: number): DayOccurrence[] => {
    const result: DayOccurrence[] = [];
    const inRange = (day: number, start: Date, end: Date): boolean => {
      start.setHours(0, 0, 0, 0);
      end.setHours(23, 59, 59, 999);
      const target = new Date(viewYear, viewMonth, day);
      target.setHours(0, 0, 0, 0);
      return target >= start && target <= end;
    };
    for (const event of safeEvents) {
      if (!event?.date) continue;
      const start = new Date(event.date + 'T12:00:00');
      if (isNaN(start.getTime())) continue;
      const end = event.dateEnd ? new Date(event.dateEnd + 'T12:00:00') : start;
      if (isNaN(end.getTime())) continue;
      if (inRange(day, start, end)) result.push({ event, type: 'evento' });
    }
    return result;
  };

  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const firstDay = new Date(viewYear, viewMonth, 1).getDay();
  const startOffset = firstDay === 0 ? 6 : firstDay - 1;

  const dayHeaders = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB', 'DOM'];

  const prevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear(viewYear - 1);
    } else {
      setViewMonth(viewMonth - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear(viewYear + 1);
    } else {
      setViewMonth(viewMonth + 1);
    }
  };

  const monthNames = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

  const upcomingEvents = useMemo(() => {
    return safeEvents
      .filter(e => {
        if (!e.date) return false;
        const d = new Date(e.date + 'T12:00:00');
        if (isNaN(d.getTime())) return false;
        return d.getMonth() === viewMonth && d.getFullYear() === viewYear;
      })
      .sort((a, b) => new Date(a.date + 'T12:00:00').getTime() - new Date(b.date + 'T12:00:00').getTime())
      .slice(0, 10);
  }, [safeEvents, viewMonth, viewYear]);

  const handleDayClick = (day: number) => {
    const occurrences = getOccurrencesForDay(day);
    const dateObj = new Date(viewYear, viewMonth, day);
    if (occurrences.length === 0) {
      const dateStr = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      openCreateModal(dateStr);
      return;
    }
    const uniqueEvents = Array.from(new Map(occurrences.map(o => [o.event.id, o.event])).values());
    setSelectedDayEvents(uniqueEvents);
    setSelectedDate(dateObj.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' }));
  };

  const closeModal = () => {
    setSelectedDayEvents(null);
    setSelectedDate(null);
  };

  const formatDate = (dateStr?: string) => {
    if (!dateStr) return '—';
    const d = new Date(dateStr + 'T12:00:00');
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  const isCurrentMonth = viewMonth === today.getMonth() && viewYear === today.getFullYear();

  const paginatedEvents = useMemo(() => {
    const start = eventPage * ROWS_PER_PAGE;
    return safeEvents.slice(start, start + ROWS_PER_PAGE);
  }, [safeEvents, eventPage]);

  // A aba ORÇAMENTOS lista os eventos que ainda não viraram contrato.
  // Clientes com contrato saem daqui e passam a viver em `/clientes`.
  const budgetEvents = useMemo(
    () => safeEvents.filter(e => e.status === 'orcamento' || e.status === 'orcamento_cancelado'),
    [safeEvents],
  );

  const paginatedOrcamentos = useMemo(() => {
    const start = orcPage * ROWS_PER_PAGE;
    return budgetEvents.slice(start, start + ROWS_PER_PAGE);
  }, [budgetEvents, orcPage]);

  const totalEventPages = Math.max(1, Math.ceil(safeEvents.length / ROWS_PER_PAGE));
  const totalOrcPages = Math.max(1, Math.ceil(budgetEvents.length / ROWS_PER_PAGE));

  const handleTabChange = (tab: 'calendario' | 'eventos' | 'orcamentos' | 'estoque') => {
    setActiveTab(tab);
    setEventPage(0);
    setOrcPage(0);
  };

  return (
    <div className="relative min-h-dvh bg-black">
      {/* Header section */}
      <div className="mb-6">
        <h1 className="text-2xl md:text-[32px] font-black text-white tracking-[0.5px] mb-2 flex items-center gap-3">
          <LayoutDashboard className="text-[#CDFF00]" size={28} />
          Página Principal
        </h1>
        <p className="text-xs md:text-sm font-medium text-white/70">Bem-vindo ao painel de controle da Ventura Luz e Efeitos.</p>
      </div>

      {/* 4-tab navigation (card style) */}
      <div className="bg-[#1a1a1a] border border-[#2d2d2d] rounded-xl px-3 sm:px-6 py-3 flex gap-2 sm:gap-6 mb-6 overflow-x-auto tab-scroll w-full">
        <button
          onClick={() => handleTabChange('calendario')}
          className={`flex items-center gap-2 px-5 py-3 rounded-lg font-semibold cursor-pointer transition-all duration-150 whitespace-nowrap ${
            activeTab === 'calendario'
              ? 'bg-[#CDFF00] text-black font-black'
              : 'text-white/60 hover:bg-[#CDFF00]/10 hover:scale-105 hover:text-white'
          }`}
        >
          <Calendar size={18} />
          CALENDÁRIO
        </button>
        <button
          onClick={() => handleTabChange('eventos')}
          className={`flex items-center gap-2 px-5 py-3 rounded-lg font-semibold cursor-pointer transition-all duration-150 whitespace-nowrap ${
            activeTab === 'eventos'
              ? 'bg-[#CDFF00] text-black font-black'
              : 'text-white/60 hover:bg-[#CDFF00]/10 hover:scale-105 hover:text-white'
          }`}
        >
          <History size={18} />
          <span className="hidden sm:inline">HISTÓRICO DE EVENTOS</span>
          <span className="sm:hidden">EVENTOS</span>
        </button>
        <button
          onClick={() => handleTabChange('orcamentos')}
          className={`flex items-center gap-2 px-5 py-3 rounded-lg font-semibold cursor-pointer transition-all duration-150 whitespace-nowrap ${
            activeTab === 'orcamentos'
              ? 'bg-[#CDFF00] text-black font-black'
              : 'text-white/60 hover:bg-[#CDFF00]/10 hover:scale-105 hover:text-white'
          }`}
        >
          <BadgeDollarSign size={18} />
          ORÇAMENTOS
        </button>
        <button
          onClick={() => handleTabChange('estoque')}
          className={`flex items-center gap-2 px-5 py-3 rounded-lg font-semibold cursor-pointer transition-all duration-150 whitespace-nowrap ${
            activeTab === 'estoque'
              ? 'bg-[#CDFF00] text-black font-black'
              : 'text-white/60 hover:bg-[#CDFF00]/10 hover:scale-105 hover:text-white'
          }`}
        >
          <Package size={18} />
          ESTOQUE
        </button>
      </div>

      {/* CALENDÁRIO */}
      {activeTab === 'calendario' && (
        <>
        <div className="bg-[#1a1a1a] border border-[#2d2d2d] rounded-xl shadow-[0_4px_12px_rgba(0,0,0,0.3)] overflow-hidden transition-all duration-200">
          {/* Top bar */}
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-4 p-6 border-b border-[#2d2d2d]">
            <div className="flex items-center gap-3">
              <Calendar className="w-6 h-6 text-[#CDFF00]" />
              <div>
                <h2 className="text-xl font-black text-white tracking-tight">Calendário de Eventos</h2>
                <p className="text-sm text-white/70 opacity-60">Visualize e acompanhe seus compromissos agendados.</p>
              </div>
            </div>
            <div className="flex items-center gap-2 sm:gap-3 w-full sm:w-auto">
              <div className="flex items-center gap-1 sm:gap-2 bg-black border border-[#2d2d2d] rounded-lg px-2 sm:px-3 py-1.5 flex-1 sm:flex-none justify-center">
                <button onClick={prevMonth} className="p-2 hover:scale-110 hover:text-[#CDFF00] rounded-md transition-all duration-150 min-w-[44px] min-h-[44px] flex items-center justify-center">
                  <ChevronLeft size={18} className="text-neutral-300" />
                </button>
                <span className="text-sm sm:text-base font-black text-white min-w-[100px] sm:min-w-[140px] text-center select-none">
                  {monthNames[viewMonth]} {viewYear}
                </span>
                <button onClick={nextMonth} className="p-2 hover:scale-110 hover:text-[#CDFF00] rounded-md transition-all duration-150 min-w-[44px] min-h-[44px] flex items-center justify-center">
                  <ChevronRight size={18} className="text-neutral-300" />
                </button>
              </div>
              <button
                onClick={() => openCreateModal(new Date().toISOString().split('T')[0])}
                className="rounded-lg px-4 py-2 bg-[#CDFF00] text-black font-black text-xs uppercase tracking-widest shadow-[0_4px_12px_rgba(205,255,0,0.2)] hover:scale-105 hover:shadow-[0_6px_16px_rgba(205,255,0,0.3)] transition-all duration-150 min-h-[44px] shrink-0"
              >
                + CRIAR
              </button>
            </div>
          </div>

          {/* Legend bar */}
          <div className="flex flex-wrap items-center gap-4 px-6 py-3 border-b border-[#2d2d2d] bg-black/40">
            <span className="text-xs font-semibold uppercase tracking-widest text-white/60 shrink-0">Status:</span>
            {Object.entries(statusLabel).map(([key, label]) => (
              <div key={key} className="flex items-center gap-2 shrink-0">
                <div className={`w-2 h-2 rounded-full ${statusBg[key]}`} />
                <span className="text-xs text-white/60 font-medium">{label}</span>
              </div>
            ))}
          </div>

          {/* Two-column layout */}
          <div className="flex flex-col lg:flex-row">
            {/* Left - Calendar Grid */}
            <div className="flex-1 p-4 md:p-6">
              <div className="grid grid-cols-7 gap-1 sm:gap-1.5 md:gap-3">
                {dayHeaders.map(d => (
                  <div key={d} className="text-center text-xs font-bold uppercase tracking-widest text-white/60 py-1 pb-2 shrink-0">
                    {d}
                  </div>
                ))}
                {Array.from({ length: startOffset }).map((_, i) => (
                  <div key={`empty-${i}`} />
                ))}
                {Array.from({ length: daysInMonth }).map((_, i) => {
                  const day = i + 1;
                  const dayOccurrences = getOccurrencesForDay(day);
                  const isToday = day === today.getDate() && isCurrentMonth;
                  const occurrenceColor = (type: DayOccurrence['type'], status?: string) => {
                    return getStatusColor(status);
                  };
                  return (
                    <div
                      key={day}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleDayClick(day)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleDayClick(day); }}
                      className={`relative flex flex-col items-center justify-center aspect-square rounded-lg border select-none transition-all duration-150 cursor-pointer
                        ${isToday
                          ? 'bg-[#CDFF00] border-[#CDFF00] text-black font-black shadow-[0_4px_12px_rgba(205,255,0,0.3)]'
                          : 'bg-[#1a1a1a] border-[#2d2d2d] text-white/80 hover:border-[#CDFF00] hover:bg-[#2a2a2a] active:border-[#CDFF00] active:bg-[#2a2a2a]'
                        }`}
                      style={{ minHeight: 44 }}
                    >
                      <span className={`text-base font-bold leading-none ${isToday ? 'text-black font-black' : 'font-semibold'}`}>
                        {day}
                      </span>
                      {dayOccurrences.length > 0 && (
                        <div className="flex items-center gap-1 mt-1.5">
                          {dayOccurrences.slice(0, 3).map((occ, idx) => (
                            <span
                              key={occ.event.id + '-' + occ.type + '-' + idx}
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: occurrenceColor(occ.type, occ.event.status) }}
                            />
                          ))}
                          {dayOccurrences.length > 3 && (
                            <span className={`text-[8px] font-bold ${isToday ? 'text-black/70' : 'text-white/40'}`}>+{dayOccurrences.length - 3}</span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right - Upcoming Events Panel */}
            <div className="w-full lg:w-[400px] border-t lg:border-t-0 lg:border-l border-[#2d2d2d] bg-black/40">
              <div className="p-4 md:p-6">
                <div className="flex items-center justify-between mb-5">
                  <h4 className="text-xs font-black text-[#CDFF00] uppercase tracking-widest">Próximos Eventos</h4>
                  <span className="text-[10px] font-bold text-white/40">{upcomingEvents.length}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {upcomingEvents.map((event, idx) => {
                    const eventDate = event.date ? new Date(event.date + 'T12:00:00') : null;
                    const daysUntil = eventDate ? Math.ceil((eventDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)) : null;
                    return (
                      <button
                        key={event.id}
                        onClick={() => {
                          setSelectedDayEvents([event]);
                          setSelectedDate(
                            event.date
                              ? new Date(event.date + 'T12:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })
                              : '—'
                          );
                        }}
                        className={`w-full text-left bg-[#1a1a1a] border border-[#2d2d2d] rounded-xl p-4 transition-all duration-150 hover:border-[#CDFF00] hover:shadow-[0_8px_20px_rgba(0,0,0,0.4)] hover:scale-[1.03] group card-clickable ${idx > 0 ? '' : ''}`}
                      >
                        <div className="flex items-center justify-between mb-3">
                          <div className="w-11 h-11 rounded-lg bg-black/60 border border-[#2d2d2d] flex flex-col items-center justify-center shrink-0">
                            <span className="text-base font-black text-white leading-none">
                              {eventDate ? eventDate.getDate() : '—'}
                            </span>
                            <span className="text-[8px] text-white/40 uppercase font-bold mt-0.5">
                              {eventDate ? eventDate.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '') : ''}
                            </span>
                          </div>
                          <span className={`badge ${event.status ? statusBg[event.status] : 'bg-[#2a2a2a]'} ${event.status === 'evento_confirmado' ? 'text-black font-black' : 'text-white font-bold'}`}>
                            {event.status ? statusLabel[event.status] : '—'}
                          </span>
                        </div>
                        <p className="text-sm font-bold text-white truncate group-hover:underline leading-snug pl-1">{event.title || 'Sem título'}</p>
                        <div className="flex items-center gap-1.5 text-[10px] text-white/50 mt-2 pl-1">
                          {event.eventType && <span className="font-semibold">{eventTypeLabel(event.eventType)}</span>}
                          {event.time && <><span>•</span><span>{event.time}</span></>}
                        </div>
                        {daysUntil !== null && (
                          <p className="text-[10px] text-[#CDFF00]/80 font-bold mt-2 pl-1">
                            {daysUntil === 0 ? 'HOJE' : daysUntil === 1 ? 'AMANHÃ' : `Em ${daysUntil} dias`}
                          </p>
                        )}
                      </button>
                    );
                  })}
                  {upcomingEvents.length === 0 && (
                    <div className="col-span-2 flex flex-col items-center justify-center text-center py-10">
                      <Calendar size={64} className="text-[#2d2d2d] mb-3" strokeWidth={1.5} />
                      <p className="text-sm font-medium text-white/40 mb-4">Nenhum evento futuro por enquanto.</p>
                      <button
                        onClick={() => openCreateModal(new Date().toISOString().split('T')[0])}
                        className="rounded-lg px-5 py-3 bg-[#CDFF00] text-black font-black text-xs uppercase tracking-widest shadow-[0_4px_12px_rgba(205,255,0,0.2)] hover:scale-105 hover:shadow-[0_6px_16px_rgba(205,255,0,0.3)] transition-all duration-150"
                      >
                        + CRIAR EVENTO
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Gráfico de Eventos por Status */}
        <div className="p-4 md:p-8 border-t border-[#2d2d2d]">
          <div className="flex items-center gap-2 mb-6">
            <div className="w-9 h-9 rounded-lg bg-[#1a1a1a] border border-[#2d2d2d] flex items-center justify-center shrink-0">
              <Activity className="w-4 h-4 text-[#CDFF00]" aria-hidden="true" />
            </div>
            <h2 className="text-lg md:text-xl font-black text-white tracking-tight">Eventos por Status — {monthNames[viewMonth]} {viewYear}</h2>
          </div>
          <div className="bg-[#1a1a1a] border border-[#2d2d2d] rounded-xl p-4 md:p-6 shadow-[0_4px_12px_rgba(0,0,0,0.3)]">
            <ResponsiveContainer width="100%" height={260}>
              <BarChart key={`chart-${viewMonth}-${viewYear}`} data={eventCountsByStatus} margin={{ top: 20, right: 20, left: 0, bottom: 10 }} barCategoryGap="30%">
                <defs>
                  <linearGradient id="statusBarGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#ffffff" stopOpacity={0.9} />
                    <stop offset="100%" stopColor="#CDFF00" stopOpacity={0.75} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#2d2d2d" vertical={false} />
                <XAxis
                  dataKey="name"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: '#aaaaaa', fontSize: 11, fontWeight: 700 }}
                  dy={8}
                />
                <YAxis hide />
                <Tooltip cursor={{ fill: 'rgba(255,255,255,0.04)' }} content={<ChartTooltipContent formatter={(v: number) => `${v} evento(s)`} />} />
                <Bar dataKey="value" radius={[8, 8, 0, 0]} background={{ fill: '#2d2d2d', radius: 8 }} isAnimationActive animationDuration={500}>
                  <LabelList
                    dataKey="value"
                    position="inside"
                    fill="#000"
                    fontSize={18}
                    fontWeight={900}
                    offset={-8}
                  />
                  {eventCountsByStatus.map((entry, index) => (
                    <Cell key={index} fill={entry.color} fillOpacity={entry.value > 0 ? 1 : 0.25} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {displayLogs.length > 0 && (
            <div className="space-y-3">
              {displayLogs.map((log) => {
                const Icon = ACTION_ICONS[log.acao] || Activity;
                return (
                  <div key={log.id} className="flex items-start gap-3">
                    <div className="w-7 h-7 rounded-full bg-[#1a1a1a] border border-[#2d2d2d] flex items-center justify-center shrink-0 mt-0.5">
                      <Icon className="w-3.5 h-3.5 text-[#CDFF00]" strokeWidth={2} aria-hidden="true" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs md:text-sm text-white leading-snug">{sanitizeDescription(log.descricao)}</p>
                      <p className="text-[10px] md:text-xs text-neutral-400 font-medium mt-0.5">há {formatRelativeTime(log.timestamp)}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
      </>)}

      {/* HISTÓRICO DE EVENTOS */}
      {activeTab === 'eventos' && (
        <div className="bg-[#1a1a1a] border border-[#2d2d2d] rounded-xl shadow-sm overflow-hidden">
          {/* Desktop Table */}
          <div className="overflow-x-auto hidden md:block">
            <table className="w-full min-w-[800px] text-left">
              <thead>
                <tr className="border-b border-[#2d2d2d]">
                  <th className="text-[10px] font-black uppercase tracking-widest text-neutral-500 px-4 py-3">Cliente</th>
                  <th className="text-[10px] font-black uppercase tracking-widest text-neutral-500 px-4 py-3">Tipo</th>
                  <th className="text-[10px] font-black uppercase tracking-widest text-neutral-500 px-4 py-3">Data</th>
                  <th className="text-[10px] font-black uppercase tracking-widest text-neutral-500 px-4 py-3">Cidade</th>
                  <th className="text-[10px] font-black uppercase tracking-widest text-neutral-500 px-4 py-3">Status</th>
                  <th className="text-[10px] font-black uppercase tracking-widest text-neutral-500 px-4 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                {paginatedEvents.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-8 text-neutral-500 text-xs italic">Nenhum evento encontrado.</td>
                  </tr>
                ) : (
                  paginatedEvents.map(event => (
                    <tr key={event.id} className="border-b border-[#2d2d2d] hover:bg-[#1a1a1a] transition-colors">
                      <td className="px-4 py-3 text-sm text-white">{event.client || event.title || '—'}</td>
                      <td className="px-4 py-3 text-sm text-neutral-300">{eventTypeLabel(event.eventType)}</td>
                      <td className="px-4 py-3 text-sm text-neutral-300">{formatDate(event.date)}</td>
                      <td className="px-4 py-3 text-sm text-neutral-300">{event.city || '—'}</td>
                      <td className="px-4 py-3">
                        {event.status ? (
                          <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${
event.status === 'evento_confirmado' ? 'bg-[#3b82f6] text-white' :
                            event.status === 'orcamento' ? 'bg-[#eab308] text-white' :
                            event.status === 'orcamento_cancelado' ? 'bg-[#ef4444] text-white' :
                            event.status === 'evento_concluido' ? 'bg-[#22c55e] text-white' :
                            'bg-[#2a2a2a] text-white'
                          }`}>
                            {statusLabel[event.status] || event.status}
                          </span>
                        ) : (
                          <span className="text-neutral-500 text-xs">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          onClick={() => {
                            const name = event.client || event.title || 'este evento';
                            if (confirm(`Tem certeza que deseja excluir "${name}"?`)) {
                              deleteEvent(event.id);
                            }
                          }}
                           className="p-2 rounded-md text-neutral-500 hover:text-red-400 hover:bg-red-400/10 transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"
                          title="Excluir evento"
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile Card View */}
          <div className="md:hidden">
            {paginatedEvents.length === 0 ? (
              <div className="text-center py-8 text-neutral-500 text-xs italic">Nenhum evento encontrado.</div>
            ) : (
              <div className="divide-y divide-[#2d2d2d]">
                {paginatedEvents.map(event => (
                  <div key={event.id} className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-white font-bold truncate">{event.client || event.title || '—'}</p>
                        <p className="text-[11px] text-neutral-400">{eventTypeLabel(event.eventType)} {event.city ? `· ${event.city}` : ''}</p>
                      </div>
                      {event.status ? (
                        <span className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          event.status === 'evento_confirmado' ? 'bg-[#3b82f6] text-white' :
                          event.status === 'orcamento' ? 'bg-[#eab308] text-white' :
                          event.status === 'orcamento_cancelado' ? 'bg-[#ef4444] text-white' :
                          event.status === 'evento_concluido' ? 'bg-[#22c55e] text-white' :
                          'bg-[#2a2a2a] text-white'
                        }`}>
                          {statusLabel[event.status] || event.status}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-neutral-300">{formatDate(event.date)}</span>
                      <button
                        onClick={() => {
                          const name = event.client || event.title || 'este evento';
                          if (confirm(`Tem certeza que deseja excluir "${name}"?`)) {
                            deleteEvent(event.id);
                          }
                        }}
                        className="p-2 rounded-md text-neutral-500 hover:text-red-400 hover:bg-red-400/10 transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"
                        title="Excluir evento"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Pagination footer */}
          <div className="flex items-center justify-between px-4 py-3 border-t border-[#2d2d2d] bg-[#1a1a1a]">
            <span className="text-[11px] text-neutral-500">
              Página {eventPage + 1} de {totalEventPages} ({safeEvents.length} registros)
            </span>
            <div className="flex items-center gap-2">
              <button
                disabled={eventPage === 0}
                onClick={() => setEventPage(p => Math.max(0, p - 1))}
                className={`px-3 py-2 text-[10px] font-bold uppercase tracking-widest rounded-md transition-colors min-h-[36px] ${
                  eventPage === 0
                    ? 'text-neutral-600 cursor-not-allowed'
                    : 'text-white hover:bg-[#2a2a2a]'
                }`}
              >
                Anterior
              </button>
              <button
                disabled={eventPage >= totalEventPages - 1}
                onClick={() => setEventPage(p => Math.min(totalEventPages - 1, p + 1))}
                className={`px-3 py-2 text-[10px] font-bold uppercase tracking-widest rounded-md transition-colors min-h-[36px] ${
                  eventPage >= totalEventPages - 1
                    ? 'text-neutral-600 cursor-not-allowed'
                    : 'text-white hover:bg-[#2a2a2a]'
                }`}
              >
                Próximo
              </button>
            </div>
          </div>
        </div>
      )}

      {/* HISTÓRICO DE ORÇAMENTOS */}
      {activeTab === 'orcamentos' && (
        <div className="bg-[#1a1a1a] border border-[#2d2d2d] rounded-xl shadow-sm overflow-hidden">
          {/* Desktop Table */}
          <div className="overflow-x-auto hidden md:block">
            <table className="w-full min-w-[800px] text-left">
              <thead>
                <tr className="border-b border-[#2d2d2d]">
                  <th className="text-[10px] font-black uppercase tracking-widest text-neutral-500 px-4 py-3">Cliente</th>
                  <th className="text-[10px] font-black uppercase tracking-widest text-neutral-500 px-4 py-3">Data de Criação</th>
                  <th className="text-[10px] font-black uppercase tracking-widest text-neutral-500 px-4 py-3">Valor Total</th>
                  <th className="text-[10px] font-black uppercase tracking-widest text-neutral-500 px-4 py-3">Status</th>
                  <th className="text-[10px] font-black uppercase tracking-widest text-neutral-500 px-4 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                {paginatedOrcamentos.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="text-center py-8 text-neutral-500 text-xs italic">Nenhum orçamento encontrado.</td>
                  </tr>
                ) : (
                  paginatedOrcamentos.map(event => (
                    <tr key={event.id} className="border-b border-[#2d2d2d] hover:bg-[#1a1a1a] transition-colors">
                      <td className="px-4 py-3 text-sm text-white">{event.client || '—'}</td>
                      <td className="px-4 py-3 text-sm text-neutral-300">{formatDate(event.date)}</td>
                      <td className="px-4 py-3 text-sm text-[#CDFF00] font-bold">
                        {formatCurrency((event.valorTotal || 0) + (event.desconto || 0))}
                      </td>
                      <td className="px-4 py-3">
                        <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#2a2a2a] text-white">
                          {event.status ? statusLabel[event.status] : '—'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          onClick={() => {
                            if (confirm(`Tem certeza que deseja excluir o orçamento de "${event.client || '—'}"?`)) {
                              deleteEvent(event.id);
                            }
                          }}
                           className="p-2 rounded-md text-neutral-500 hover:text-red-400 hover:bg-red-400/10 transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"
                          title="Excluir orçamento"
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile Card View */}
          <div className="md:hidden">
            {paginatedOrcamentos.length === 0 ? (
              <div className="text-center py-8 text-neutral-500 text-xs italic">Nenhum orçamento encontrado.</div>
            ) : (
              <div className="divide-y divide-[#2d2d2d]">
                {paginatedOrcamentos.map(event => (
                  <div key={event.id} className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-white font-bold truncate">{event.client || '—'}</p>
                        <p className="text-[11px] text-neutral-400">{formatDate(event.date)}</p>
                      </div>
                      <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#2a2a2a] text-white">
                        {event.status ? statusLabel[event.status] : '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-sm text-[#CDFF00] font-bold">
                        {formatCurrency((event.valorTotal || 0) + (event.desconto || 0))}
                      </span>
                      <button
                        onClick={() => {
                          if (confirm(`Tem certeza que deseja excluir o orçamento de "${event.client || '—'}"?`)) {
                            deleteEvent(event.id);
                          }
                        }}
                        className="p-2 rounded-md text-neutral-500 hover:text-red-400 hover:bg-red-400/10 transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"
                        title="Excluir orçamento"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Pagination footer */}
          <div className="flex items-center justify-between px-4 py-3 border-t border-[#2d2d2d] bg-[#1a1a1a]">
            <span className="text-[11px] text-neutral-500">
              Página {orcPage + 1} de {totalOrcPages} ({budgetEvents.length} registros)
            </span>
            <div className="flex items-center gap-2">
              <button
                disabled={orcPage === 0}
                onClick={() => setOrcPage(p => Math.max(0, p - 1))}
                className={`px-3 py-2 text-[10px] font-bold uppercase tracking-widest rounded-md transition-colors min-h-[36px] ${
                  orcPage === 0
                    ? 'text-neutral-600 cursor-not-allowed'
                    : 'text-white hover:bg-[#2a2a2a]'
                }`}
              >
                Anterior
              </button>
              <button
                disabled={orcPage >= totalOrcPages - 1}
                onClick={() => setOrcPage(p => Math.min(totalOrcPages - 1, p + 1))}
                className={`px-3 py-2 text-[10px] font-bold uppercase tracking-widest rounded-md transition-colors min-h-[36px] ${
                  orcPage >= totalOrcPages - 1
                    ? 'text-neutral-600 cursor-not-allowed'
                    : 'text-white hover:bg-[#2a2a2a]'
                }`}
              >
                Próximo
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ESTOQUE DE EVENTOS */}
      {activeTab === 'estoque' && (
        <EstoqueDeEventos onMessage={showToast} />
      )}

      {/* Event Detail Modal */}
      {selectedDayEvents && (
        <div className="fixed inset-0 bg-black/80 flex items-start sm:items-center justify-center z-[100] p-0 sm:p-4 overlay-scroll modal-root" onClick={closeModal}>
          <div className="bg-[#1a1a1a] border border-[#2d2d2d] rounded-t-2xl sm:rounded-lg w-full max-w-lg max-h-[90dvh] mt-auto overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between p-4 border-b border-[#2d2d2d]">
              <h3 className="text-sm font-black uppercase tracking-widest text-[#CDFF00]">
                Eventos — {selectedDate}
              </h3>
              <button onClick={closeModal} className="p-2 hover:bg-[#2a2a2a] rounded-md transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center">
                <X size={16} className="text-neutral-400" />
              </button>
            </div>
            <div className="p-4 space-y-4">
              {selectedDayEvents.map(event => (
                <div key={event.id} className="bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg p-4 space-y-3">
                  {/* Status badge */}
                  <div className="flex justify-between items-start">
                    <span className="text-white font-bold text-sm">{event.title || 'Evento'}</span>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleEditEvent(event)}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-md text-[10px] font-bold text-[#CDFF00] border border-[#CDFF00]/30 hover:bg-[#CDFF00]/10 transition-colors min-h-[44px]"
                      >
                        <Pencil size={11} />
                        Editar
                      </button>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${event.status ? statusBg[event.status] : 'bg-[#2a2a2a]'} text-white`}>
                        {event.status ? statusLabel[event.status] : '—'}
                      </span>
                    </div>
                  </div>

                  {/* Client info */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    {event.client && (
                      <div className="col-span-1 sm:col-span-2">
                        <span className="text-neutral-500">Cliente:</span>{' '}
                        <span className="text-white font-medium">{event.client}</span>
                      </div>
                    )}
                    {event.clientPhone && (
              <div className="flex flex-wrap items-center gap-2">
                        <span className="text-neutral-500">Telefone:</span>{' '}
                        <span className="text-white">{event.clientPhone}</span>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); window.open(generateWhatsAppLink(event.clientPhone!), '_blank'); }}
                          className="text-[#25D366] hover:text-[#CDFF00] transition-colors"
                          title="Enviar mensagem via WhatsApp"
                        >
                          <MessageCircle size={14} />
                        </button>
                      </div>
                    )}
                    {event.clientCpf && (
                      <div>
                        <span className="text-neutral-500">CPF:</span>{' '}
                        <span className="text-white">{event.clientCpf}</span>
                      </div>
                    )}
                    {event.clientCnpj && (
                      <div>
                        <span className="text-neutral-500">CNPJ:</span>{' '}
                        <span className="text-white">{event.clientCnpj}</span>
                      </div>
                    )}
                    {event.eventType && (
                      <div>
                        <span className="text-neutral-500">Tipo:</span>{' '}
                        <span className="text-[#CDFF00] font-bold">{eventTypeLabel(event.eventType)}</span>
                      </div>
                    )}
                    <div>
                      <span className="text-neutral-500">Data:</span>{' '}
                      <span className="text-white">{formatDate(event.date)}</span>
                    </div>
                    {event.time && (
                      <div>
                        <span className="text-neutral-500">Horário:</span>{' '}
                        <span className="text-white">{event.time}</span>
                      </div>
                    )}
                    {(event.valorTotal ?? 0) > 0 && (
                      <div>
                        <span className="text-neutral-500">Valor:</span>{' '}
                        <span className="text-[#CDFF00] font-bold">{formatCurrency(event.valorTotal!)}</span>
                      </div>
                    )}
                    {event.local && (
                      <div className="col-span-2">
                        <span className="text-neutral-500">Local:</span>{' '}
                        <span className="text-white">{event.local}</span>
                      </div>
                    )}
                  </div>

                  {/* Event milestones */}
                  <div className="border-t border-[#2d2d2d] pt-3">
                    <p className="text-[9px] font-black uppercase tracking-widest text-neutral-400 mb-2">Marcos do Evento</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {isSingleDayEvent(event.date, event.dateEnd) ? (
                        <div className="bg-[#1a1a1a] rounded-md p-2 text-center sm:col-span-2">
                          <p className="text-[8px] text-neutral-500 uppercase tracking-wider">Data do Evento</p>
                          <p className="text-[11px] text-white font-bold mt-0.5 truncate">{formatDate(event.date)}</p>
                        </div>
) : (
                    <div>
                          <div className="bg-[#1a1a1a] rounded-md p-2 text-center">
                            <p className="text-[8px] text-neutral-500 uppercase tracking-wider">Início</p>
                            <p className="text-[11px] text-white font-bold mt-0.5 truncate">{formatDate(event.date)}</p>
                          </div>
                          <div className="bg-[#1a1a1a] rounded-md p-2 text-center">
                            <p className="text-[8px] text-neutral-500 uppercase tracking-wider">Término</p>
                            <p className="text-[11px] text-white font-bold mt-0.5 truncate">{event.dateEnd ? formatDate(event.dateEnd) : '—'}</p>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Create Event/Client Modal */}
      {isCreateOpen && (
        <div className="fixed inset-0 bg-black/80 flex items-start sm:items-center justify-center z-[100] p-0 sm:p-4 overlay-scroll modal-root" onClick={() => { setEditingEventId(null); setIsCreateOpen(false); }}>
          <div className="bg-[#1a1a1a] border border-[#2d2d2d] rounded-t-2xl sm:rounded-lg w-full sm:max-w-4xl max-h-[95dvh] mt-auto sm:max-h-[90dvh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between p-4 border-b border-[#2d2d2d] shrink-0">
              <h3 className="text-sm font-black uppercase tracking-widest text-[#CDFF00]">{editingEventId ? 'Editar Orçamento' : 'Novo Orçamento'}</h3>
              <button onClick={() => { setEditingEventId(null); setIsCreateOpen(false); }} className="min-w-[44px] min-h-[44px] flex items-center justify-center hover:bg-[#2a2a2a] rounded-md transition-colors">
                <X size={16} className="text-neutral-400" />
              </button>
            </div>
            {/* Mode toggle — 3 colunas */}
            <div className="grid grid-cols-3 shrink-0 border-b border-[#2d2d2d]">
              <button
                onClick={() => setAbaAtiva('evento')}
                className={`px-3 py-3 text-[10px] font-black uppercase leading-tight transition-colors min-w-0 ${abaAtiva === 'evento' ? 'text-[#CDFF00] bg-[#1f1f1f] shadow-[inset_0_-2px_0_0_#CDFF00]' : 'text-neutral-500 hover:text-white'}`}
              >
                Orçamento
              </button>
              <button
                onClick={() => openLinkedTab('despesas')}
                className={`px-3 py-3 text-[10px] font-black uppercase leading-tight transition-colors min-w-0 flex items-center justify-center gap-1.5 border-l border-[#2d2d2d] ${abaAtiva === 'despesas' ? 'text-[#CDFF00] bg-[#1f1f1f] shadow-[inset_0_-2px_0_0_#CDFF00]' : 'text-neutral-500 hover:text-white'}`}
              >
                {!editingEventId && <Lock size={10} className="shrink-0" />}
                <span className="min-w-0"><span className="sm:hidden">Despesas</span><span className="hidden sm:inline">Despesas do Evento</span></span>
              </button>
              <button
                onClick={() => openLinkedTab('contrato')}
                className={`px-3 py-3 text-[10px] font-black uppercase leading-tight transition-colors min-w-0 flex items-center justify-center gap-1.5 border-l border-[#2d2d2d] ${abaAtiva === 'contrato' ? 'text-[#CDFF00] bg-[#1f1f1f] shadow-[inset_0_-2px_0_0_#CDFF00]' : 'text-neutral-500 hover:text-white'}`}
              >
                {!editingEventId && <Lock size={10} className="shrink-0" />}
                <span className="min-w-0"><span className="sm:hidden">Contrato</span><span className="hidden sm:inline">Emissão do Contrato</span></span>
              </button>
            </div>
            {abaAtiva === 'despesas' ? (
              <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 [&::-webkit-scrollbar]:w-[6px] [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-[#2a2a2a] [&::-webkit-scrollbar-thumb]:rounded-[10px] [&::-webkit-scrollbar-thumb:hover]:bg-[#555]">
                <div className="mx-auto w-full max-w-3xl">
                  <DespesasDoEvento eventId={editingEventId} eventDate={formData.date} />
                </div>
              </div>
            ) : abaAtiva === 'contrato' ? (
              <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 [&::-webkit-scrollbar]:w-[6px] [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-[#2a2a2a] [&::-webkit-scrollbar-thumb]:rounded-[10px] [&::-webkit-scrollbar-thumb:hover]:bg-[#555]">
                <div className="mx-auto w-full max-w-3xl">
                {submitError && <ErrorBanner message={submitError} className="mb-3" />}
                <EmissaoContrato
                  eventId={editingEventId}
                  data={contractData}
                  onNameChange={value => setFormData(prev => ({ ...prev, name: value }))}
                  onWhatsappChange={value => setFormData(prev => ({ ...prev, whatsapp: value }))}
                  onCpfChange={value => setFormData(prev => ({ ...prev, cpf: value }))}
                  onRgChange={value => setFormData(prev => ({ ...prev, rg: value }))}
                  onPersonTypeChange={value => setFormData(prev => ({
                    ...prev,
                    personType: value,
                    ...(value === 'pj'
                      ? { cpf: '', rg: '', clientGender: '' }
                      : { cnpj: '', stateRegistration: '' }),
                  }))}
                  onCnpjChange={value => setFormData(prev => ({ ...prev, cnpj: value }))}
                  onStateRegistrationChange={value => setFormData(prev => ({ ...prev, stateRegistration: value }))}
                  onAddressChange={value => setFormData(prev => ({ ...prev, clientAddress: value }))}
                  onGenderChange={value => setFormData(prev => ({ ...prev, clientGender: value }))}
                  onServicesChange={services => setFormData(prev => ({ ...prev, contractServices: services }))}
                  onDownPaymentChange={(value, type) => setFormData(prev => ({ ...prev, downPayment: value, downPaymentType: type }))}
                  onSave={handleSaveContractData}
                  saving={isSavingContract}
                />
                </div>
              </div>
            ) : (
            <form onSubmit={handleCreateSubmit} className="flex-1 min-h-0 flex flex-col">
              <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-5 [&::-webkit-scrollbar]:w-[6px] [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-[#2a2a2a] [&::-webkit-scrollbar-thumb]:rounded-[10px] [&::-webkit-scrollbar-thumb:hover]:bg-[#555]">
              {/* Coluna única — mesmo alinhamento da aba Emissão do Contrato */}
              <div className="mx-auto w-full max-w-3xl space-y-6">
              {/* Seção 1 — quem é o cliente + dados do evento */}
              <div className="space-y-5 min-w-0">
                  <div>
                    <label className="block text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-1.5 flex items-center gap-1.5">
                      <User size={12} /> Nome
                    </label>
                    <input type="text" value={formData.name} onChange={e => setFormData(prev => ({ ...prev, name: e.target.value }))}
                      className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white focus:border-[#CDFF00] outline-none" required />
                  </div>
                  <div>
                    <label className="block text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-1.5 flex items-center gap-1.5">
                      <Phone size={12} /> WhatsApp
                    </label>
                    <input type="text" value={formData.whatsapp} onChange={e => setFormData(prev => ({ ...prev, whatsapp: e.target.value }))}
                      className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white focus:border-[#CDFF00] outline-none" required />
                  </div>
                <p className="text-[10px] text-neutral-500 leading-relaxed">
                  Os dados pessoais do cliente (CPF, RG, endereço) são solicitados apenas na aba
                  Emissão do Contrato, e ficam salvos somente quando o contrato é gerado.
                </p>
              </div>
              {/* Event fields — common to both modes */}
              <div className="border-t border-[#2d2d2d] pt-4">
                <p className="text-[9px] font-black uppercase tracking-widest text-neutral-400 mb-3">Dados do Evento</p>
                <div className="space-y-3">
                  <div ref={eventTypeRef}>
                    <label className="block text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-1.5 flex items-center gap-1.5">
                      <CalendarDays size={12} /> Tipo de Evento
                    </label>
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setEventTypeOpen(prev => !prev)}
                        className={`w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-left flex items-center justify-between gap-2 transition-colors ${formData.eventType ? 'text-white' : 'text-neutral-500'} focus:border-[#CDFF00] outline-none`}
                      >
                        <span>{formData.eventType ? EVENT_TYPES.find(t => t.value === formData.eventType)?.label || formData.eventType : 'Selecionar...'}</span>
                        <ChevronDown size={14} className={`text-neutral-500 transition-transform ${eventTypeOpen ? 'rotate-180' : ''}`} />
                      </button>
                      {eventTypeOpen && (
                        <div className="mt-1 bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg overflow-hidden z-50 shadow-xl">
                          {EVENT_TYPES.map(t => (
                            <button
                              type="button"
                              key={t.value}
                              onClick={() => { setFormData(prev => ({ ...prev, eventType: t.value })); setEventTypeOpen(false); }}
                              className={`w-full text-left px-3 py-2 text-sm transition-colors ${formData.eventType === t.value ? 'bg-[#2a2a2a] text-[#CDFF00] font-bold' : 'text-white hover:bg-[#2a2a2a]'}`}
                            >
                              {t.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {formData.eventType === 'Outros' && (
                      <div className="mt-3">
                        <input type="text" value={formData.outroEventoType} onChange={e => setFormData(prev => ({ ...prev, outroEventoType: e.target.value }))}
                          placeholder="Especifique o tipo de evento..."
                          className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white placeholder-neutral-600 focus:border-[#CDFF00] outline-none" />
                      </div>
                    )}
                  </div>
                  {/* Cidade */}
                  <div>
                    <label className="block text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-1.5 flex items-center gap-1.5">
                      <MapPin size={12} /> Cidade
                    </label>
                    <input type="text" value={formData.city} onChange={e => setFormData(prev => ({ ...prev, city: e.target.value }))}
                      placeholder="Ex: São Paulo, SP"
                      className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white placeholder-neutral-600 focus:border-[#CDFF00] outline-none" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-1.5 flex items-center gap-1.5">
                      <MapPin size={12} /> Local do Evento
                    </label>
                    <input type="text" value={formData.local} onChange={e => setFormData(prev => ({ ...prev, local: e.target.value }))}
                      placeholder="Ex: Fazenda Terra do Sol"
                      className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white placeholder-neutral-600 focus:border-[#CDFF00] outline-none" />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-1.5 flex items-center gap-1.5">
                        <CalendarDays size={12} /> Data do Evento
                      </label>
                      <input type="date" value={formData.date} onChange={e => setFormData(prev => ({ ...prev, date: e.target.value }))}
                        className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white focus:border-[#CDFF00] outline-none" style={{ colorScheme: 'dark' }} required />
                    </div>
                    <div>
                      <label className="block text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-1.5 flex items-center gap-1.5">
                        <Clock size={12} /> Horário
                      </label>
                      <input type="time" value={formData.time} onChange={e => setFormData(prev => ({ ...prev, time: e.target.value }))}
                        className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white focus:border-[#CDFF00] outline-none" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-1.5 flex items-center gap-1.5">
                      <CalendarDays size={12} /> Data de Término
                    </label>
                    <input type="date" value={formData.dateEnd || ''} onChange={e => setFormData(prev => ({ ...prev, dateEnd: e.target.value }))}
                      className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white focus:border-[#CDFF00] outline-none" style={{ colorScheme: 'dark' }} />
</div>
                  {/* Status do Evento */}
                  <div>
                    <label className="block text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-1.5 flex items-center gap-1.5">
                      <Flag size={12} /> Status do Evento
                    </label>
                    <div className="relative">
                      <select
                        value={formData.status || 'orcamento'}
                        onChange={e => setFormData(prev => ({ ...prev, status: e.target.value as CalendarEvent['status'] }))}
                        className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white appearance-none focus:border-[#CDFF00] outline-none"
                      >
                        {Object.entries(statusLabel).map(([key, label]) => (
                          <option key={key} value={key}>{label}</option>
                        ))}
                      </select>
                      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-2.5 h-2.5 rounded-full" style={{ backgroundColor: getStatusColor(formData.status) }} />
                    </div>
                  </div>
              {/* Seção 2 — itens do orçamento, valores e observação */}
              <div className="space-y-5 min-w-0">
                  {/* Itens do Orçamento */}
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <p className="text-[9px] font-black uppercase tracking-widest text-neutral-400">Itens do Orçamento</p>
                      <button type="button" onClick={() => { setOrcSearch(''); setOrcSearchOpen(true); }}
                        className="flex items-center gap-1 text-[10px] font-bold text-[#CDFF00] hover:text-white transition-colors">
                        <Plus size={12} /> Adicionar Item
                      </button>
                    </div>

                    {/* Orçamento search combobox */}
                    {orcSearchOpen && (
                      <div ref={orcSearchRef} className="mb-3">
                        {showCreateItemForm || orcamentoItems.length === 0 ? (
                          <div className="bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg p-3 space-y-2">
                            <p className="text-[9px] font-black uppercase tracking-widest text-neutral-400">Criar item no estoque de eventos</p>
                            <input
                              type="text"
                              value={newItemForm.name}
                              onChange={e => setNewItemForm(prev => ({ ...prev, name: e.target.value }))}
                              placeholder="Nome do item (obrigatório)"
                              className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white placeholder-neutral-600 outline-none focus:border-[#CDFF00]"
                              autoFocus
                              autoComplete="off"
                            />
                            <select
                              value={newItemForm.category}
                              onChange={e => setNewItemForm(prev => ({ ...prev, category: e.target.value }))}
                              className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white outline-none focus:border-[#CDFF00] [color-scheme:dark]"
                            >
                              {EVENT_STOCK_CATEGORIES.map(cat => (
                                <option key={cat} value={cat}>{cat}</option>
                              ))}
                            </select>
                            <textarea
                              rows={2}
                              value={newItemForm.observacao}
                              onChange={e => setNewItemForm(prev => ({ ...prev, observacao: e.target.value }))}
                              placeholder="Observação interna (não exportada)..."
                              className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white placeholder-neutral-600 outline-none focus:border-[#CDFF00] resize-none"
                            />
                            <div className="flex items-center justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setShowCreateItemForm(false);
                                  if (orcamentoItems.length === 0) setOrcSearchOpen(false);
                                }}
                                className="px-3 py-2 text-[10px] font-black uppercase tracking-widest text-neutral-500 hover:text-white transition-all"
                              >
                                Cancelar
                              </button>
                              <button
                                type="button"
                                onClick={handleCreateEventItem}
                                disabled={!newItemForm.name.trim()}
                                className="flex items-center gap-1.5 px-3 py-2 bg-[#CDFF00] text-black rounded-lg text-[10px] font-black uppercase tracking-widest hover:bg-[#a1e600] transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                <Plus size={12} /> Salvar e adicionar
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg overflow-hidden focus-within:border-[#CDFF00] transition-colors">
                              <Search size={14} className="text-neutral-500 ml-3 shrink-0" />
                              <input
                                type="text"
                                value={orcSearch}
                                onChange={e => setOrcSearch(e.target.value)}
                                onFocus={() => setOrcSearchOpen(true)}
                                placeholder="Buscar item no orçamento..."
                                className="w-full bg-transparent border-none px-2 py-2 text-sm text-white placeholder-neutral-600 outline-none"
                                autoFocus
                                autoComplete="off"
                              />
                              <button type="button" onClick={() => setOrcSearchOpen(false)}
                                className="p-2 hover:bg-[#2a2a2a] transition-colors">
                                <X size={14} className="text-neutral-500" />
                              </button>
                            </div>
                            <div className="mt-1 bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg max-h-44 overflow-y-auto shadow-xl">
                              {filteredOrcItems.length === 0 ? (
                                <div className="px-3 py-2 text-xs text-neutral-500 italic">Nenhum item no estoque de eventos</div>
                              ) : (
                                filteredOrcItems.map(item => (
                                  <button
                                    type="button"
                                    key={item.id}
                                    onClick={() => handleSelectItem(item)}
                                    className="w-full text-left px-3 py-2 text-sm text-white hover:bg-[#2a2a2a] transition-colors flex items-center justify-between gap-2"
                                  >
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span className="truncate">{item.name}</span>
                                      {item.category && (
                                        <span className="text-[9px] text-neutral-500 uppercase shrink-0">{item.category}</span>
                                      )}
                                    </div>
                                  </button>
                                ))
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => setShowCreateItemForm(true)}
                              className="mt-1 w-full flex items-center justify-center gap-1 px-3 py-2 text-[10px] font-black uppercase tracking-widest text-[#CDFF00] hover:bg-[#2a2a2a] transition-colors rounded-lg"
                            >
                              <Plus size={12} /> Criar novo item
                            </button>
                          </>
                        )}
                      </div>
                    )}

                    {pendingItem && (
                      <div className="bg-[#1a1a1a] border border-[#CDFF00] rounded-lg p-3 space-y-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-[#CDFF00] font-bold uppercase">Item selecionado:</span>
                          <span className="text-sm text-white font-medium">{pendingItem.name}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400">Valor de locação (R$)</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            autoFocus
                            value={pendingItemValue}
                            onChange={e => setPendingItemValue(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') handleConfirmAddItem(); if (e.key === 'Escape') handleCancelAddItem(); }}
                            placeholder="0,00"
                            className="flex-1 bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-2 py-1.5 text-sm text-white text-right focus:border-[#CDFF00] outline-none"
                          />
                        </div>
                        <div className="flex gap-2">
                          <button type="button" onClick={handleConfirmAddItem}
                            className="flex-1 py-1.5 bg-[#CDFF00] text-black text-[10px] font-black uppercase tracking-widest rounded-lg hover:bg-[#a3e602] transition-colors">
                            Confirmar
                          </button>
                          <button type="button" onClick={handleCancelAddItem}
                            className="px-3 py-1.5 bg-[#2a2a2a] text-neutral-400 text-[10px] font-black uppercase tracking-widest rounded-lg hover:bg-[#444] transition-colors">
                            Cancelar
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="space-y-1">
                      {formData.orcamentoItems.map(item => (
                        <div key={item.id} className="flex items-center gap-2 py-2 px-1 border-b border-[#2d2d2d] last:border-b-0">
                          <span className="flex-1 text-sm text-white truncate">{item.item}</span>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={item.valorUnit || ''}
                            onChange={e => handleUpdateItemValor(item.id, parseFloat(e.target.value) || 0)}
                            className="w-24 bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-2 py-1 text-xs text-white text-right focus:border-[#CDFF00] outline-none"
                            placeholder="R$ 0,00"
                          />
                          <button type="button" onClick={() => handleRemoveItem(item.id)}
                            className="p-1 hover:bg-[#2a2a2a] rounded-md transition-colors shrink-0">
                            <Trash2 size={12} className="text-red-400" />
                          </button>
                        </div>
                      ))}
                      {formData.orcamentoItems.length === 0 && !orcSearchOpen && (
                        <div className="text-center py-3 bg-[#1a1a1a] border border-dashed border-[#2d2d2d] rounded-lg">
                          <p className="text-[10px] text-neutral-500 italic">Clique em "Adicionar Item" para buscar ou criar itens no estoque de eventos</p>
                        </div>
                      )}
                    </div>

                    {/* Financial footer */}
                    <div className="border-t border-[#2d2d2d] pt-3 mt-3 space-y-2">
                      <div className="flex items-center justify-between gap-4">
                        <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 shrink-0">Valor do Evento (R$)</label>
                        <input type="number" min="0" step="0.01" value={formData.valor}
                          onChange={e => setFormData(prev => ({ ...prev, valor: Math.max(0, Number(e.target.value) || 0) }))}
                          className="w-28 bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-2 py-1.5 text-sm text-white text-right focus:border-[#CDFF00] outline-none" />
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <label className="text-[10px] font-black uppercase tracking-widest text-neutral-400 shrink-0">Desconto (R$)</label>
                        <input type="number" min="0" step="0.01" value={formData.desconto}
                          onChange={e => setFormData(prev => ({ ...prev, desconto: Math.max(0, Number(e.target.value) || 0) }))}
                          className="w-28 bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-2 py-1.5 text-sm text-white text-right focus:border-[#CDFF00] outline-none" />
                      </div>
                      <div className="border-t border-[#2d2d2d] pt-2 flex items-center justify-between">
                        <span className="text-xs font-black uppercase tracking-widest text-[#CDFF00]">Valor Total do Aluguel</span>
                        <span className="text-base font-black text-white">R$ {total.toFixed(2)}</span>
                      </div>
                    </div>
                  </div>
                  {/* Observação */}
                  <div>
                    <label className="block text-[10px] font-black uppercase tracking-widest text-neutral-400 mb-1.5 flex items-center gap-1.5">
                      <AlertCircle size={12} /> Observação
                    </label>
                    <textarea value={formData.observacao} onChange={e => setFormData(prev => ({ ...prev, observacao: e.target.value }))}
                      placeholder="Informações adicionais sobre o evento..."
                      rows={3}
                      className="w-full bg-[#1a1a1a] border border-[#2d2d2d] rounded-lg px-3 py-2 text-sm text-white placeholder-neutral-600 focus:border-[#CDFF00] outline-none resize-none" />
                  </div>
</div>
                </div>
                </div>
              </div>
              </div>
                {submitError && (
                <div className="shrink-0 px-4 sm:px-5 pb-3">
                  <ErrorBanner message={submitError} className="mx-auto w-full max-w-3xl" />
                </div>
              )}
              <div className="shrink-0 border-t border-[#2d2d2d] bg-[#1a1a1a] p-3 sm:p-4">
                <div className="mx-auto w-full max-w-3xl grid grid-cols-2 sm:flex sm:items-center sm:gap-2">
                {editingEventId && (
                  <button type="button" onClick={handleDeleteEvent}
                    className="col-span-2 sm:col-span-1 sm:shrink-0 py-3 px-3 bg-transparent border border-[#EF4444]/40 text-[#EF4444] font-bold text-[10px] uppercase tracking-wider rounded-lg hover:bg-[#EF4444]/10 hover:border-[#EF4444] transition-all flex items-center justify-center gap-2 min-w-0">
                    <Trash2 size={14} className="shrink-0" />
                    <span className="truncate">Excluir</span>
                  </button>
                )}
                <button type="button" onClick={handleExportPDF}
                  className="col-span-1 py-3 px-2 sm:flex-1 bg-[#1a1a1a] border border-[#2d2d2d] text-white font-bold text-[10px] uppercase tracking-wider rounded-lg hover:bg-[#2a2a2a] hover:border-[#555] transition-all flex items-center justify-center gap-2 min-w-0">
                  <FileText size={14} className="shrink-0" />
                  <span className="truncate">{isContrato ? 'Contrato (PDF)' : 'Orçamento (PDF)'}</span>
                </button>
                <button type="button" onClick={handleSendWhatsApp}
                  className="col-span-1 py-3 px-2 sm:flex-1 bg-[#1a1a1a] border border-[#25D366]/40 text-[#25D366] font-bold text-[10px] uppercase tracking-wider rounded-lg hover:bg-[#25D366]/10 hover:border-[#25D366] transition-all flex items-center justify-center gap-2 min-w-0">
                  <MessageCircle size={14} className="shrink-0" />
                  <span className="truncate">Enviar WhatsApp</span>
                </button>
                <button type="submit"
                  className="col-span-2 sm:flex-[1.5] py-3 px-2 bg-[#CDFF00] text-black font-bold text-[10px] uppercase tracking-wider rounded-lg hover:bg-[#a1e600] transition-colors text-center leading-tight min-w-0">
                  <span className="block truncate">{editingEventId ? 'Salvar Alterações' : 'Agendar Evento'}</span>
                </button>
                </div>
              </div>
            </form>)}
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed bottom-20 sm:bottom-5 left-1/2 -translate-x-1/2 z-[200] bg-[#CDFF00] text-black text-xs font-black uppercase tracking-widest px-5 py-3 rounded-full shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
};

export default CRMDashboard;