import React from "react";
import { ChevronLeft } from "lucide-react";

interface ErrorStateProps {
  message: string;
  retryLabel?: string;
  onRetry?: () => void;
  /** Full-page states keep a way back. */
  onBack?: () => void;
}

/** Shown when something could not be loaded: says what happened and offers a way on. */
export const ErrorState: React.FC<ErrorStateProps> = ({ message, retryLabel, onRetry, onBack }) => (
  <div className={onBack ? "min-h-screen bg-white p-6" : ""}>
    {onBack && (
      <button onClick={onBack} className="p-3 bg-gray-100 rounded-2xl">
        <ChevronLeft size={24} className="rtl:rotate-180" />
      </button>
    )}
    <div role="alert" className="flex flex-col items-center justify-center py-16 text-center gap-6">
      <p className="text-sm font-bold text-gray-500 max-w-[280px]">{message}</p>
      {onRetry && (
        <button onClick={onRetry} className="px-8 py-3 bg-black text-white rounded-2xl font-bold text-sm active:scale-95 transition-all">
          {retryLabel}
        </button>
      )}
    </div>
  </div>
);
