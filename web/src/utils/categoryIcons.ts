// web/src/utils/categoryIcons.ts
import type { LucideIcon } from 'lucide-react';
import {
  Utensils,
  Car,
  Home,
  Smartphone,
  PlayCircle,
  BookOpen,
  ShoppingCart,
  Film,
  HeartPulse,
  Sparkles,
  Users,
  GraduationCap,
  Zap,
  Dumbbell,
  TrendingUp,
  Gift,
  Cpu,
  Tag,
  Banknote,
  Briefcase,
  RefreshCw,
  CreditCard,
  ArrowDownCircle,
  ArrowLeftRight,
  Plane,
  Wallet,
} from 'lucide-react';
import { getCategoryToken, LOCKED_FINANCIAL_TOKENS } from '@shared/theme/tokens';
import type { TransactionType } from '@shared/types/database';

export { getCategoryToken };

export function getCategoryLucideIcon(category: string, type?: TransactionType): LucideIcon {
  const lower = (category || '').toLowerCase();

  if (lower === 'self transfer') {
    return ArrowLeftRight;
  }
  if (lower === 'credit card payment') {
    return CreditCard;
  }

  if (type === 'income') {
    if (lower.includes('pocket') || lower.includes('allowance')) return Wallet;
    if (lower.includes('salary')) return Banknote;
    if (lower.includes('freelance')) return Briefcase;
    if (lower.includes('stipend') || lower.includes('scholar')) return GraduationCap;
    if (lower.includes('invest') || lower.includes('dividend')) return TrendingUp;
    if (lower.includes('gift') || lower.includes('bonus')) return Gift;
    if (lower.includes('refund') || lower.includes('cashback')) return RefreshCw;
    if (lower.includes('card')) return CreditCard;
    return ArrowDownCircle;
  }

  if (type === 'borrow_given' || type === 'borrow_taken') {
    if (lower.includes('dinner') || lower.includes('split')) return Users;
    if (lower.includes('trip')) return Plane;
    if (lower.includes('emergency')) return HeartPulse;
    return ArrowLeftRight;
  }

  if (lower.includes('food') || lower.includes('dining') || lower.includes('restaurant') || lower.includes('eat') || lower.includes('cafe')) {
    return Utensils;
  }
  if (lower.includes('travel') || lower.includes('cab') || lower.includes('metro') || lower.includes('transport') || lower.includes('bus')) {
    return Car;
  }
  if (lower.includes('rent') || lower.includes('hostel') || lower.includes('home') || lower.includes('room')) {
    return Home;
  }
  if (lower.includes('recharge') || lower.includes('data') || lower.includes('mobile') || lower.includes('wifi') || lower.includes('phone')) {
    return Smartphone;
  }
  if (lower.includes('subscript') || lower.includes('netflix') || lower.includes('spotify') || lower.includes('ott') || lower.includes('stream')) {
    return PlayCircle;
  }
  if (lower.includes('book') || lower.includes('stationery') || lower.includes('educat') || lower.includes('study')) {
    return BookOpen;
  }
  if (lower.includes('shop') || lower.includes('clothing') || lower.includes('amazon') || lower.includes('cart')) {
    return ShoppingCart;
  }
  if (lower.includes('entertain') || lower.includes('movie') || lower.includes('game') || lower.includes('party')) {
    return Film;
  }
  if (lower.includes('grocer')) return ShoppingCart;
  if (lower.includes('health') || lower.includes('med') || lower.includes('doctor')) {
    return HeartPulse;
  }
  if (lower.includes('care') || lower.includes('salon') || lower.includes('beauty')) {
    return Sparkles;
  }
  if (lower.includes('friend') || lower.includes('frnd') || lower.includes('split') || lower.includes('peer')) {
    return Users;
  }
  if (lower.includes('college') || lower.includes('clg') || lower.includes('course') || lower.includes('tuition') || lower.includes('exam')) {
    return GraduationCap;
  }
  if (lower.includes('bill') || lower.includes('utilit') || lower.includes('electric') || lower.includes('gas') || lower.includes('water') || lower.includes('power')) {
    return Zap;
  }
  if (lower.includes('gym') || lower.includes('fitness') || lower.includes('workout') || lower.includes('sport')) {
    return Dumbbell;
  }
  if (lower.includes('invest') || lower.includes('stock') || lower.includes('crypto') || lower.includes('mutual') || lower.includes('gold')) {
    return TrendingUp;
  }
  if (lower.includes('gift') || lower.includes('donation') || lower.includes('charity')) {
    return Gift;
  }
  if (lower.includes('gadget') || lower.includes('tech') || lower.includes('laptop') || lower.includes('pc')) {
    return Cpu;
  }

  return Tag;
}

export function getCategoryColorStyle(
  category: string,
  type?: TransactionType,
  mode: 'dark' | 'light' = 'dark'
): { bg: string; text: string } {
  const financial = LOCKED_FINANCIAL_TOKENS[mode];
  const lower = (category || '').trim().toLowerCase();
  if (lower === 'self transfer' || lower === 'credit card payment') {
    return { bg: 'var(--accent-muted)', text: 'var(--accent)' };
  }
  if (type === 'income') return { bg: financial.incomeMuted, text: financial.income };
  if (type === 'borrow_given') return { bg: financial.lentMuted, text: financial.lent };
  if (type === 'borrow_taken') return { bg: financial.borrowedMuted, text: financial.borrowed };
  const token = getCategoryToken(category);
  return { bg: token.bg, text: token.text };
}

export function getCategoryIconSpec(
  category: string,
  type?: TransactionType,
  mode: 'dark' | 'light' = 'dark'
): { icon: LucideIcon; color: string; bg: string } {
  const { bg, text } = getCategoryColorStyle(category, type, mode);
  return {
    icon: getCategoryLucideIcon(category, type),
    color: text,
    bg,
  };
}

export const POPULAR_CATEGORY_TEMPLATES = [
  'Groceries',
  'Health & Medical',
  'Personal Care',
  'Bills & Utilities',
  'Education/College',
  'Investments',
  'Gifts & Celebrations',
  'For Friends / Split',
  'Fitness & Gym',
  'Gadgets & Tech',
] as const;

export const POPULAR_INCOME_TEMPLATES = [
  'Pocket Money',
  'Allowance',
  'Stipend',
  'Scholarship',
  'Bonus',
  'Dividend',
  'Side Hustle',
  'Rental Income',
  'Part-time',
] as const;
