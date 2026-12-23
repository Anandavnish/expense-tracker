// web/src/components/ManageCategoriesModal.tsx
import React, { useEffect, useState } from 'react';
import { X, Plus, Edit3, Trash2, ArrowUp, ArrowDown, RotateCcw, Check, Eye, EyeOff } from 'lucide-react';
import { useFinanceStore } from '../store/financeStore';
import { isCategoryExcludedFromSpending } from '@shared/utils/financeMath';
import {
  getCategoryLucideIcon,
  getCategoryColorStyle,
  POPULAR_CATEGORY_TEMPLATES,
  POPULAR_INCOME_TEMPLATES,
} from '../utils/categoryIcons';
import { useSettingsStore } from '../store/settingsStore';

interface ManageCategoriesModalProps {
  isOpen: boolean;
  initialTab?: 'expense' | 'income';
  onClose: () => void;
}

export const ManageCategoriesModal: React.FC<ManageCategoriesModalProps> = ({
  isOpen,
  initialTab = 'expense',
  onClose,
}) => {
  if (!isOpen) return null;
  return <ManageCategoriesDialog key={initialTab} initialTab={initialTab} onClose={onClose} />;
};

const ManageCategoriesDialog: React.FC<{
  initialTab: 'expense' | 'income';
  onClose: () => void;
}> = ({ initialTab, onClose }) => {
  const {
    categories,
    addCategory,
    updateCategory,
    removeCategory,
    reorderCategories,
    resetCategoriesToDefault,
    incomeCategories,
    excludedSpendingCategories,
    toggleCategorySpendingVisibility,
    addIncomeCategory,
    updateIncomeCategory,
    removeIncomeCategory,
    reorderIncomeCategories,
    resetIncomeCategoriesToDefault,
  } = useFinanceStore();
  const { effectiveTheme } = useSettingsStore();

  const [activeTab, setActiveTab] = useState<'expense' | 'income'>(initialTab);
  const [newCatInput, setNewCatInput] = useState('');
  const [editingCat, setEditingCat] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const isIncomeTab = activeTab === 'income';
  const activeList = isIncomeTab ? incomeCategories : categories;
  const activeTemplates = isIncomeTab ? POPULAR_INCOME_TEMPLATES : POPULAR_CATEGORY_TEMPLATES;

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatInput.trim()) return;
    if (isIncomeTab) addIncomeCategory(newCatInput.trim());
    else addCategory(newCatInput.trim());
    setNewCatInput('');
  };

  const handleSaveEdit = async (cat: string) => {
    if (editValue.trim() && editValue.trim().toLowerCase() !== cat.toLowerCase()) {
      if (isIncomeTab) await updateIncomeCategory(cat, editValue.trim());
      else await updateCategory(cat, editValue.trim());
    }
    setEditingCat(null);
    setEditValue('');
  };

  const moveCategory = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= activeList.length) return;
    const copy = [...activeList];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    if (isIncomeTab) reorderIncomeCategories(copy);
    else reorderCategories(copy);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl w-full max-w-lg max-h-[88vh] flex flex-col shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-[var(--text-primary)]">Manage Categories</h3>
            <p className="text-[11px] text-[var(--text-muted)]">
              {activeList.length} {activeTab} categories • Synced across Phone &amp; Web
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (window.confirm(`Restore default ${activeTab} categories and order?`)) {
                  if (isIncomeTab) resetIncomeCategoriesToDefault();
                  else resetCategoriesToDefault();
                }
              }}
              className="p-2 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
              title="Reset to defaults"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="p-2 rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-elevated)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Expense / Income Tab Switcher */}
        <div className="px-5 pt-3">
          <div className="grid grid-cols-2 gap-1.5 bg-[var(--bg)] p-1 rounded-xl border border-[var(--border)]">
            <button
              type="button"
              onClick={() => {
                setActiveTab('expense');
                setEditingCat(null);
                setNewCatInput('');
              }}
              className={`py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                activeTab === 'expense'
                  ? 'btn-primary'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Expense ({categories.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('income');
                setEditingCat(null);
                setNewCatInput('');
              }}
              className={`py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                activeTab === 'income'
                  ? 'btn-primary'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Income ({incomeCategories.length})
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Add Category */}
          <form onSubmit={handleAdd} className="flex gap-2">
            <input
              type="text"
              value={newCatInput}
              onChange={(e) => setNewCatInput(e.target.value)}
              placeholder={
                isIncomeTab ? 'New income category (e.g. Pocket Money)...' : 'New category name...'
              }
              className="flex-1 px-3 py-2 rounded-xl bg-[var(--bg)] border border-[var(--border)] text-sm outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-xl text-xs font-semibold btn-primary flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          </form>

          {/* Popular Templates */}
          <div className="flex flex-wrap gap-1.5">
            {activeTemplates
              .filter((t) => !activeList.some((c) => c.toLowerCase() === t.toLowerCase()))
              .map((tpl) => (
                <button
                  key={tpl}
                  type="button"
                  onClick={() => (isIncomeTab ? addIncomeCategory(tpl) : addCategory(tpl))}
                  className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-[var(--surface-elevated)] text-[var(--text-secondary)] border border-[var(--border)] hover:border-[var(--accent)] cursor-pointer"
                >
                  + {tpl}
                </button>
              ))}
          </div>

          {/* Categories List */}
          <div className="space-y-2">
            {activeList.map((cat, idx) => {
              const Icon = getCategoryLucideIcon(cat, activeTab);
              const style = getCategoryColorStyle(cat, activeTab, effectiveTheme);
              const isFallback = cat.toLowerCase() === 'other' || cat.toLowerCase() === 'others';
              const isHiddenFromChart =
                !isIncomeTab && isCategoryExcludedFromSpending(cat, excludedSpendingCategories);

              return (
                <div
                  key={cat}
                  className={`flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl bg-[var(--surface-elevated)]/55 border border-[var(--border)] ${
                    isHiddenFromChart ? 'opacity-70' : ''
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <div
                      className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                      style={{ backgroundColor: style.bg, color: style.text }}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    {editingCat === cat ? (
                      <div className="flex items-center gap-1.5 flex-1">
                        <input
                          type="text"
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          autoFocus
                          className="flex-1 px-2.5 py-1 rounded-lg bg-[var(--bg)] border border-[var(--accent)] text-sm outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(cat)}
                          className="p-1.5 rounded-lg btn-primary cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-medium text-[var(--text-primary)] truncate">
                          {cat}
                        </span>
                        {isHiddenFromChart ? (
                          <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-[var(--surface)] border border-[var(--border)] text-[var(--text-muted)] shrink-0">
                            Hidden from chart
                          </span>
                        ) : null}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {!isIncomeTab ? (
                      <button
                        type="button"
                        onClick={() => toggleCategorySpendingVisibility(cat)}
                        className={`p-1.5 rounded-lg cursor-pointer transition ${
                          isHiddenFromChart
                            ? 'text-[var(--accent)] bg-[var(--accent-muted)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--surface)]'
                        }`}
                        title={
                          isHiddenFromChart
                            ? 'Hidden from Spending chart (click to show)'
                            : 'Visible in Spending chart (click to hide)'
                        }
                      >
                        {isHiddenFromChart ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => moveCategory(idx, -1)}
                      disabled={idx === 0}
                      className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-25 cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveCategory(idx, 1)}
                      disabled={idx === activeList.length - 1}
                      className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-25 cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCat(cat);
                        setEditValue(cat);
                      }}
                      className="p-1.5 rounded-lg text-[var(--accent)] hover:bg-[var(--accent-muted)] cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    {!isFallback ? (
                      <button
                        type="button"
                        onClick={() => (isIncomeTab ? removeIncomeCategory(cat) : removeCategory(cat))}
                        className="p-1.5 rounded-lg text-[var(--expense)] hover:bg-[var(--expense-muted)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
