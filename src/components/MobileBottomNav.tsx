import { Activity, Download, HardDrive, Settings } from 'lucide-react';
import type { WorkspaceTab } from '../types';

interface MobileBottomNavProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  activeJobsCount: number;
  cachedFilesCount: number;
}

export function MobileBottomNav({
  activeTab,
  onSelectTab,
  activeJobsCount,
  cachedFilesCount,
}: MobileBottomNavProps) {
  const tabs: Array<{ id: WorkspaceTab; label: string; icon: typeof Download; count?: number }> = [
    { id: 'extractor', label: 'Télécharger', icon: Download },
    { id: 'jobs', label: 'Tâches', icon: Activity, count: activeJobsCount },
    { id: 'cache', label: 'Cache', icon: HardDrive, count: cachedFilesCount },
    { id: 'settings', label: 'Réglages', icon: Settings },
  ];

  return (
    <nav
      aria-label="Navigation mobile"
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-white/95 dark:bg-[#050a14]/95 backdrop-blur-md border-t border-slate-200 dark:border-[#1c2a44] grid grid-cols-4 items-center px-2"
    >
      {tabs.map((t) => {
        const Icon = t.icon;
        const active = activeTab === t.id;
        return (
          <button
            key={t.id}
            type="button"
            onClick={() => onSelectTab(t.id)}
            className={`relative min-h-[44px] flex flex-col items-center justify-center gap-1 rounded-xl transition-colors ${
              active
                ? 'text-[#05b97c]'
                : 'text-slate-500 dark:text-[#8b97ad] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {active && (
              <span
                aria-hidden="true"
                className="absolute top-0 w-7 h-0.5 rounded-full bg-[#05b97c]"
              />
            )}
            <Icon className={`w-5 h-5 ${active ? 'stroke-[2.3]' : ''}`} />
            <span className="text-[11px] font-medium tracking-tight leading-none whitespace-nowrap">
              {t.label}
            </span>
            {t.count && t.count > 0 ? (
              <span className="absolute top-1.5 right-3 text-[10px] font-mono font-bold text-[#05b97c] tabular-nums">
                {t.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </nav>
  );
}
