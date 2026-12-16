import { Activity, Download, HardDrive, Moon, Settings, Sun } from 'lucide-react';
import type { WorkspaceTab } from '../types';
import { VidTryLogo } from './VidTryLogo';

interface SidebarProps {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  activeJobsCount: number;
  cachedFilesCount: number;
  darkMode: boolean;
  onToggleTheme: () => void;
}

export function Sidebar({
  activeTab,
  onSelectTab,
  activeJobsCount,
  cachedFilesCount,
  darkMode,
  onToggleTheme,
}: SidebarProps) {
  const navItems: Array<{
    id: WorkspaceTab;
    label: string;
    icon: typeof Download;
    count?: number;
  }> = [
    { id: 'extractor', label: 'Télécharger', icon: Download },
    {
      id: 'jobs',
      label: 'Tâches',
      icon: Activity,
      count: activeJobsCount > 0 ? activeJobsCount : undefined,
    },
    {
      id: 'cache',
      label: 'Cache local',
      icon: HardDrive,
      count: cachedFilesCount > 0 ? cachedFilesCount : undefined,
    },
    { id: 'settings', label: 'Réglages', icon: Settings },
  ];

  return (
    <aside className="hidden md:flex flex-col justify-between w-64 shrink-0 h-screen sticky top-0 bg-white dark:bg-[#0c1424] border-r border-slate-200 dark:border-[#1c2a44]">
      <div>
        <div className="h-16 px-5 border-b border-slate-200 dark:border-[#1c2a44] flex items-center">
          <a
            href="#extractor"
            onClick={(e) => {
              e.preventDefault();
              onSelectTab('extractor');
            }}
            className="flex items-center gap-3 whitespace-nowrap shrink-0"
          >
            <VidTryLogo className="w-8 h-8 rounded-lg shrink-0" />
            <span className="font-display text-lg font-extrabold tracking-tight text-slate-900 dark:text-white">
              Vid Try
            </span>
          </a>
        </div>

        <nav className="p-3.5 space-y-1" aria-label="Navigation principale">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`w-full min-h-[44px] flex items-center justify-between px-3.5 py-2.5 text-sm font-medium rounded-xl transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-[#05b97c]/12 text-[#049b68] dark:text-[#05b97c] font-semibold'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-[#8b97ad] dark:hover:bg-white/[0.04] dark:hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3 truncate">
                  <Icon className="w-[18px] h-[18px] shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.count !== undefined && (
                  <span
                    className={`text-xs font-mono tabular-nums ml-2 shrink-0 ${
                      isActive ? 'text-[#05b97c]' : 'text-slate-400 dark:text-[#6e7b91]'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="p-3.5 border-t border-slate-200 dark:border-[#1c2a44]">
        <div
          role="group"
          aria-label="Thème de l’interface"
          className="grid grid-cols-2 p-1 rounded-xl bg-slate-100 dark:bg-[#050a14] border border-slate-200 dark:border-[#1c2a44]"
        >
          <button
            type="button"
            onClick={() => {
              if (!darkMode) onToggleTheme();
            }}
            className={`min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
              darkMode
                ? 'bg-white dark:bg-[#142038] text-white shadow-sm'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            <Moon className="w-3.5 h-3.5 text-[#05b97c]" />
            <span>Sombre</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (darkMode) onToggleTheme();
            }}
            className={`min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
              !darkMode
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-[#8b97ad] hover:text-white'
            }`}
          >
            <Sun className="w-3.5 h-3.5 text-amber-500" />
            <span>Clair</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
