import React, { useState } from 'react';
import {
  CreditCard,
  Layers,
  Sparkles,
  ChevronDown,
  ChevronUp,
  Receipt,
  Zap,
  ArrowRight,
  Wallet,
  Repeat,
} from 'lucide-react';
import { MonthInstallmentsAndSingleSummary } from '../types';
import { formatCurrency, getMonthName, formatExpenseDisplayTitle } from '../utils/formatters';

interface NonRecurringExpensesSummaryProps {
  summary: MonthInstallmentsAndSingleSummary;
  onFilterByAllInstallments?: () => void;
  onFilterByLastInstallments?: () => void;
  onFilterBySingleExpenses?: () => void;
  onFilterByRecurringSingleExpenses?: () => void;
  onOpenAiAssistant?: (queryType?: 'SINGLE' | 'LAST_INSTALLMENTS' | 'COMBINED' | 'ALL_INSTALLMENTS') => void;
  className?: string;
}

export const NonRecurringExpensesSummary: React.FC<NonRecurringExpensesSummaryProps> = ({
  summary,
  onFilterByAllInstallments,
  onFilterByLastInstallments: _onFilterByLastInstallments,
  onFilterBySingleExpenses,
  onFilterByRecurringSingleExpenses,
  onOpenAiAssistant,
  className = '',
}) => {
  const [showInstallmentsList, setShowInstallmentsList] = useState(false);
  const [showSingleList, setShowSingleList] = useState(false);
  const [showRecurringList, setShowRecurringList] = useState(false);

  const {
    referenceMonth,
    allInstallmentsTotal = 0,
    allInstallmentsCount = 0,
    allInstallments = [],
    lastInstallmentsTotal = 0,
    lastInstallmentsCount = 0,
    singleExpensesTotal = 0,
    singleExpensesCount = 0,
    singleExpenses = [],
    singleCardExpensesTotal = 0,
    singleCardExpensesCount = 0,
    singleOtherExpensesTotal = 0,
    singleOtherExpensesCount = 0,
    recurringSingleExpensesTotal = 0,
    recurringSingleExpensesCount = 0,
    recurringSingleExpenses = [],
    recurringSingleCardExpensesTotal = 0,
    recurringSingleCardExpensesCount = 0,
    recurringSingleOtherExpensesTotal = 0,
    recurringSingleOtherExpensesCount = 0,
  } = summary;

  return (
    <div className={`flex flex-col gap-4 ${className}`}>
      {/* 3-Column Bento Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Card 1: Compras Parceladas (Ativas no Mês) */}
        <div
          id="summary-installments-card"
          className="bg-white rounded-3xl border border-indigo-100 p-5 shadow-xs flex flex-col justify-between relative overflow-hidden transition-all hover:shadow-md group"
        >
          <div className="absolute top-0 right-0 w-24 h-24 bg-indigo-50 rounded-full blur-2xl -mr-8 -mt-8 pointer-events-none" />

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center font-bold">
                  <Layers className="w-4 h-4" />
                </div>
                <span className="text-xs font-black text-indigo-900 tracking-wide uppercase">
                  Compras Parceladas
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="px-2 py-0.5 bg-indigo-100 text-indigo-800 rounded-lg text-[10px] font-extrabold">
                  {allInstallmentsCount} {allInstallmentsCount === 1 ? 'parcela' : 'parcelas'}
                </span>
                {lastInstallmentsCount > 0 && (
                  <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded-lg text-[10px] font-extrabold" title="Parcelas que encerram neste mês">
                    {lastInstallmentsCount} finalizando
                  </span>
                )}
              </div>
            </div>

            <div className="mt-1">
              <span className="text-2xl font-black text-slate-900 tracking-tight">
                {formatCurrency(allInstallmentsTotal)}
              </span>
              <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                Parcelas ativas faturadas neste mês (Shopee, cartões, etc.)
              </p>
            </div>
          </div>

          {/* Details toggle / breakdown preview */}
          <div className="mt-4 pt-3 border-t border-slate-100 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              {allInstallmentsCount > 0 ? (
                <button
                  type="button"
                  onClick={() => setShowInstallmentsList((prev) => !prev)}
                  className="text-xs font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <span>{showInstallmentsList ? 'Ocultar detalhes' : `Ver ${allInstallmentsCount} parcelas`}</span>
                  {showInstallmentsList ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
              ) : (
                <span className="text-[11px] text-slate-400 italic">
                  Nenhuma parcela ativa em {getMonthName(referenceMonth)}.
                </span>
              )}

              {onFilterByAllInstallments && allInstallmentsCount > 0 && (
                <button
                  type="button"
                  onClick={onFilterByAllInstallments}
                  className="text-[11px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-2 py-1 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                  title="Filtrar apenas compras parceladas na lista abaixo"
                >
                  <span>Filtrar na tabela</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
            </div>

            {showInstallmentsList && allInstallmentsCount > 0 && (
              <div className="flex flex-col gap-1.5 mt-1 max-h-52 overflow-y-auto pr-1">
                {allInstallments.map((item) => {
                  const isFinal = item.installmentNumber === item.totalInstallments;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between p-2 rounded-xl bg-slate-50 border border-slate-100 text-xs"
                    >
                      <div className="flex flex-col truncate pr-2">
                        <div className="flex items-center gap-1.5 truncate">
                          <span className="font-bold text-slate-800 truncate">{formatExpenseDisplayTitle(item)}</span>
                          {isFinal && (
                            <span className="px-1.5 py-0.2 bg-emerald-100 text-emerald-800 text-[9px] font-black rounded">
                              Finaliza
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-indigo-600 font-semibold">
                          Parcela {item.installmentNumber || 1} de {item.totalInstallments || 1} • {item.cardName || 'Cartão'}
                        </span>
                      </div>
                      <span className="font-black text-slate-900 shrink-0">
                        {formatCurrency(item.amount)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Card 2: Compras à Vista (Separação entre Não-Recorrentes vs Recorrentes) */}
        <div
          id="summary-single-purchases-card"
          className="bg-white rounded-3xl border border-teal-100 p-5 shadow-xs flex flex-col justify-between relative overflow-hidden transition-all hover:shadow-md group"
        >
          <div className="absolute top-0 right-0 w-24 h-24 bg-teal-50 rounded-full blur-2xl -mr-8 -mt-8 pointer-events-none" />

          <div className="flex flex-col gap-3">
            {/* Bloco A: À Vista NÃO-Recorrentes (Pontuais) */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center font-bold">
                    <Receipt className="w-4 h-4" />
                  </div>
                  <div className="flex flex-col">
                    <span className="text-xs font-black text-teal-900 tracking-wide uppercase">
                      À Vista Não-Recorrentes
                    </span>
                    <span className="text-[10px] text-slate-500 font-medium">
                      Pontuais (podem não se repetir)
                    </span>
                  </div>
                </div>
                <span className="px-2 py-0.5 bg-teal-100 text-teal-800 rounded-lg text-[10px] font-extrabold shrink-0">
                  {singleExpensesCount} {singleExpensesCount === 1 ? 'item' : 'itens'}
                </span>
              </div>

              <div className="mt-0.5">
                <span className="text-2xl font-black text-slate-900 tracking-tight">
                  {formatCurrency(singleExpensesTotal)}
                </span>
              </div>

              <div className="flex flex-col gap-1 text-[11px] text-slate-600 font-medium">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1">
                    <CreditCard className="w-3 h-3 text-slate-400" />
                    Cartão à vista ({singleCardExpensesCount}):
                  </span>
                  <span className="font-bold text-slate-900">{formatCurrency(singleCardExpensesTotal)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1">
                    <Wallet className="w-3 h-3 text-slate-400" />
                    Pix / Boleto / Outros ({singleOtherExpensesCount}):
                  </span>
                  <span className="font-bold text-slate-900">{formatCurrency(singleOtherExpensesTotal)}</span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 mt-0.5">
                {singleExpensesCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => setShowSingleList((prev) => !prev)}
                    className="text-[11px] font-bold text-teal-600 hover:text-teal-800 flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <span>{showSingleList ? 'Ocultar pontuais' : `Ver ${singleExpensesCount} pontuais`}</span>
                    {showSingleList ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-400 italic">
                    Nenhuma avulsa neste mês.
                  </span>
                )}

                {onFilterBySingleExpenses && singleExpensesCount > 0 && (
                  <button
                    type="button"
                    onClick={onFilterBySingleExpenses}
                    className="text-[10px] font-bold text-teal-700 bg-teal-50 hover:bg-teal-100 px-2 py-1 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                    title="Filtrar apenas compras à vista não-recorrentes na tabela"
                  >
                    <span>Filtrar</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>

              {showSingleList && singleExpensesCount > 0 && (
                <div className="flex flex-col gap-1.5 mt-1 max-h-40 overflow-y-auto pr-1">
                  {singleExpenses.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between p-2 rounded-xl bg-teal-50/50 border border-teal-100 text-xs"
                    >
                      <div className="flex flex-col truncate pr-2">
                        <span className="font-bold text-slate-800 truncate">{formatExpenseDisplayTitle(item)}</span>
                        <span className="text-[10px] text-teal-700 font-semibold">
                          {item.paymentMethod === 'CARTAO_CREDITO'
                            ? `Cartão (${item.cardName || 'Crédito'})`
                            : item.paymentMethod || 'À vista'}
                        </span>
                      </div>
                      <span className="font-black text-slate-900 shrink-0">
                        {formatCurrency(item.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Bloco B: À Vista / Fixas RECORRENTES (Ex: Selfit, Amazon Music, Aluguel) */}
            <div className="pt-3 border-t border-slate-100 flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center font-bold">
                    <Repeat className="w-3.5 h-3.5" />
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[11px] font-black text-sky-900 tracking-wide uppercase">
                      À Vista Recorrentes / Fixas
                    </span>
                    <span className="text-[10px] text-slate-500 font-medium">
                      Ex: Selfit, assinaturas (repetem todo mês)
                    </span>
                  </div>
                </div>
                <span className="px-2 py-0.5 bg-sky-100 text-sky-800 rounded-lg text-[10px] font-extrabold shrink-0">
                  {recurringSingleExpensesCount} {recurringSingleExpensesCount === 1 ? 'item' : 'itens'}
                </span>
              </div>

              <div className="flex items-baseline justify-between">
                <span className="text-lg font-black text-sky-900 tracking-tight">
                  {formatCurrency(recurringSingleExpensesTotal)}
                </span>
                <span className="text-[10px] text-slate-500 font-medium">
                  Cartão: {formatCurrency(recurringSingleCardExpensesTotal)} ({recurringSingleCardExpensesCount}) • Outros: {formatCurrency(recurringSingleOtherExpensesTotal)} ({recurringSingleOtherExpensesCount})
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                {recurringSingleExpensesCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => setShowRecurringList((prev) => !prev)}
                    className="text-[11px] font-bold text-sky-600 hover:text-sky-800 flex items-center gap-1 transition-colors cursor-pointer"
                  >
                    <span>{showRecurringList ? 'Ocultar recorrentes' : `Ver ${recurringSingleExpensesCount} recorrentes`}</span>
                    {showRecurringList ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-400 italic">
                    Nenhuma recorrente neste mês.
                  </span>
                )}

                {onFilterByRecurringSingleExpenses && recurringSingleExpensesCount > 0 && (
                  <button
                    type="button"
                    onClick={onFilterByRecurringSingleExpenses}
                    className="text-[10px] font-bold text-sky-700 bg-sky-50 hover:bg-sky-100 px-2 py-1 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                    title="Filtrar apenas compras à vista recorrentes na tabela"
                  >
                    <span>Filtrar</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>

              {showRecurringList && recurringSingleExpensesCount > 0 && (
                <div className="flex flex-col gap-1.5 mt-1 max-h-40 overflow-y-auto pr-1">
                  {recurringSingleExpenses.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between p-2 rounded-xl bg-sky-50/60 border border-sky-100 text-xs"
                    >
                      <div className="flex flex-col truncate pr-2">
                        <span className="font-bold text-slate-800 truncate">{formatExpenseDisplayTitle(item)}</span>
                        <span className="text-[10px] text-sky-700 font-semibold">
                          Recorrente •{' '}
                          {item.paymentMethod === 'CARTAO_CREDITO'
                            ? `Cartão (${item.cardName || 'Crédito'})`
                            : item.paymentMethod || 'Fixa'}
                        </span>
                      </div>
                      <span className="font-black text-slate-900 shrink-0">
                        {formatCurrency(item.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Card 3: Soma Total Não-Recorrente (Últimas + À Vista Não-Recorrentes) */}
        <div
          id="summary-combined-nonrecurring-card"
          className="bg-gradient-to-br from-emerald-600 to-teal-800 rounded-3xl p-5 shadow-md text-white flex flex-col justify-between relative overflow-hidden"
        >
          <div className="absolute top-0 right-0 w-32 h-32 bg-white/10 rounded-full blur-2xl -mr-8 -mt-8 pointer-events-none" />

          <div className="flex flex-col gap-2 relative z-10">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-white/20 text-white flex items-center justify-center font-bold">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div className="flex flex-col">
                  <span className="text-xs font-black text-emerald-100 tracking-wide uppercase">
                    Soma Total Não-Recorrente
                  </span>
                  <span className="text-[10px] text-emerald-200/90 font-medium">
                    (Últimas + À Vista Não-Recorrentes)
                  </span>
                </div>
              </div>
              <span className="px-2 py-0.5 bg-white/20 text-white rounded-lg text-[10px] font-extrabold shrink-0">
                {lastInstallmentsCount + singleExpensesCount} itens
              </span>
            </div>

            <div className="mt-1">
              <span className="text-3xl font-black text-white tracking-tight">
                {formatCurrency(lastInstallmentsTotal + singleExpensesTotal)}
              </span>
              <p className="text-[11px] text-emerald-100 font-medium mt-0.5">
                Total de gastos pontuais que <strong>podem NÃO se repetir no próximo mês</strong>
              </p>
            </div>
          </div>

          {/* Breakdown: Últimas Parcelas + Compras à Vista Não-Recorrentes + Separação das Recorrentes */}
          <div className="mt-4 pt-3 border-t border-white/20 relative z-10 flex flex-col gap-2 text-xs text-emerald-100">
            <div className="flex items-center justify-between">
              <span>Últimas Parcelas ({lastInstallmentsCount}):</span>
              <span className="font-bold text-white">{formatCurrency(lastInstallmentsTotal)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span>À Vista Não-Recorrentes ({singleExpensesCount}):</span>
              <span className="font-bold text-white">{formatCurrency(singleExpensesTotal)}</span>
            </div>

            <div className="pt-1.5 border-t border-white/15 flex items-center justify-between text-[11px] text-emerald-100/90">
              <span className="flex items-center gap-1">
                <Repeat className="w-3 h-3 text-amber-200 shrink-0" />
                À Vista Recorrentes / Fixas ({recurringSingleExpensesCount}):
              </span>
              <span className="font-bold text-amber-200 shrink-0">{formatCurrency(recurringSingleExpensesTotal)}</span>
            </div>

            <div className="mt-1 bg-white/15 p-2.5 rounded-2xl text-[11px] text-white flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-300 shrink-0" />
              <span>
                <strong>{formatCurrency(lastInstallmentsTotal + singleExpensesTotal)}</strong> têm potencial de alívio no orçamento do mês que vem (exclui {formatCurrency(recurringSingleExpensesTotal)} de recorrentes como Selfit/fixas).
              </span>
            </div>

            {onOpenAiAssistant && (
              <button
                type="button"
                onClick={() => onOpenAiAssistant('COMBINED')}
                className="mt-2 w-full py-2 px-3 rounded-xl bg-white/20 hover:bg-white/30 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-xs"
                title="Consultar com inteligência artificial"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                <span>Analisar Alívio com I.A</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

