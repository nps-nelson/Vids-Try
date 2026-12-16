import { Plus } from 'lucide-react';
import type { WorkspaceTab } from '../types';
import { VidTryLogo } from './VidTryLogo';

interface TopBarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  onFocusExtractor: () => void;
}

export function TopBar({ activeTab, onSelectTab, onFocusExtractor }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 h-14 md:h-16 bg-white/95 dark:bg-[#050a14]/95 backdrop-blur-md border-b border-slate-200 dark:border-[#1c2a44] px-4 sm:px-6 flex items-center justify-between gap-8">
      <a
        href="#extractor"
        onClick={(e) => {
          e.preventDefault();
          onSelectTab('extractor');
        }}
        className="flex items-center gap-2.5 whitespace-nowrap shrink-0 md:hidden"
      >
        <VidTryLogo className="w-7 h-7 rounded-lg shrink-0" />
        <span className="font-display text-base font-extrabold tracking-tight text-slate-900 dark:text-white">
          Vid Try
        </span>
      </a>

      <span className="hidden md:block font-display text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
        {activeTab === 'extractor' && 'Télécharger'}
        {activeTab === 'jobs' && 'Tâches'}
        {activeTab === 'cache' && 'Cache local'}
        {activeTab === 'settings' && 'Réglages'}
      </span>

      <nav className="hidden lg:flex items-center gap-7 text-sm font-medium" aria-label="Accès rapide">
        {(
          [
            ['extractor', 'Télécharger'],
            ['jobs', 'Tâches'],
            ['cache', 'Cache local'],
            ['settings', 'Réglages'],
          ] as Array<[WorkspaceTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => onSelectTab(id)}
            className={`whitespace-nowrap shrink-0 py-1.5 border-b-2 transition-colors ${
              activeTab === id
                ? 'border-[#05b97c] text-slate-900 dark:text-white font-semibold'
                : 'border-transparent text-slate-500 hover:text-slate-900 dark:text-[#8b97ad] dark:hover:text-white'
            }`}
          >
            {label}
          </button>
        ))}
      </nav>

      <div className="shrink-0">
        <button
          type="button"
          onClick={onFocusExtractor}
          className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-bold text-[#02130e] bg-[#05b97c] hover:bg-emerald-400 rounded-xl transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4 stroke-[2.4]" />
          <span>Nouveau lien</span>
        </button>
      </div>
    </header>
  );
}
