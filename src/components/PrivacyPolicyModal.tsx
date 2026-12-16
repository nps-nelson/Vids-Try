import { Clock, FileCheck2, Lock, ShieldCheck, X } from 'lucide-react';

interface PrivacyPolicyModalProps {
  open: boolean;
  initialSection?: 'privacy' | 'terms';
  onClose: () => void;
}

export function PrivacyPolicyModal({
  open,
  initialSection = 'privacy',
  onClose,
}: PrivacyPolicyModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-modal-title"
    >
      <div className="w-full sm:max-w-2xl max-h-[88vh] bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] rounded-t-3xl sm:rounded-[28px] flex flex-col overflow-hidden shadow-2xl">
        <div className="sm:hidden pt-2.5 flex justify-center">
          <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-[#243554]" />
        </div>

        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 dark:border-[#1c2a44] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <ShieldCheck className="w-5 h-5 text-[#05b97c] shrink-0" />
            <h2
              id="privacy-modal-title"
              className="font-display text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate"
            >
              {initialSection === 'terms'
                ? 'Conditions d’utilisation — Vid Try'
                : 'Confidentialité & Cache local — Vid Try'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 dark:text-[#8b97ad] dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.05] transition-colors shrink-0"
            aria-label="Fermer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 sm:p-6 overflow-y-auto space-y-5 text-sm text-slate-700 dark:text-[#cfd8e6] leading-relaxed">
          <div className="p-4 rounded-2xl bg-[#05b97c]/10 border border-[#05b97c]/25 space-y-1.5">
            <div className="flex items-center gap-2 font-semibold text-[#049b68] dark:text-[#05b97c]">
              <Lock className="w-4 h-4 shrink-0" />
              <span>Sans compte · Sans sauvegarde distante</span>
            </div>
            <p className="text-xs text-slate-600 dark:text-[#cfd8e6] leading-relaxed">
              Vid Try fonctionne sans authentification. Aucune donnée personnelle ni média n’est conservé en dehors du navigateur local.
            </p>
          </div>

          <section className="space-y-2">
            <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
              1. Relais serveur temporaire
            </h3>
            <ul className="list-disc list-inside space-y-1.5 text-xs sm:text-sm text-slate-600 dark:text-[#9aa8c0]">
              <li>
                <strong className="text-slate-800 dark:text-white">Transmission directe</strong> : le serveur prépare le fichier puis le transmet sans conservation permanente.
              </li>
              <li>
                <strong className="text-slate-800 dark:text-white">Suppression immédiate</strong> : les fichiers temporaires sont effacés dès la fin du transfert.
              </li>
            </ul>
          </section>

          <section className="space-y-2">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#05b97c] shrink-0" />
              <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                2. Cache local (30 jours)
              </h3>
            </div>
            <ul className="list-disc list-inside space-y-1.5 text-xs sm:text-sm text-slate-600 dark:text-[#9aa8c0]">
              <li>
                <strong className="text-slate-800 dark:text-white">Stockage local uniquement</strong> : médias et préférences restent dans le cache du navigateur (IndexedDB).
              </li>
              <li>
                <strong className="text-slate-800 dark:text-white">Expiration automatique</strong> : tout élément expire et est supprimé au bout de 30 jours.
              </li>
            </ul>
          </section>

          <section className="space-y-2 pt-3 border-t border-slate-200 dark:border-[#1c2a44]">
            <div className="flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 text-[#05b97c] shrink-0" />
              <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                3. Conditions d’utilisation
              </h3>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-[#9aa8c0]">
              L’utilisateur s’assure de disposer des droits nécessaires pour les contenus traités.
            </p>
          </section>
        </div>

        <div className="px-5 sm:px-6 py-4 border-t border-slate-200 dark:border-[#1c2a44] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-6 py-2 text-sm font-bold text-[#02130e] bg-[#05b97c] hover:bg-emerald-400 rounded-xl transition-colors"
          >
            J’ai compris
          </button>
        </div>
      </div>
    </div>
  );
}
