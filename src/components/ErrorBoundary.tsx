import React from "react";

/**
 * Keeps an unexpected rendering error (or a page that failed to download) from
 * blanking the whole site: the visitor gets a message and a way to continue.
 */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  declare props: { children: React.ReactNode };
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Screen failed to render:", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const english = localStorage.getItem("lang") === "en";
    return (
      <div role="alert" className="min-h-[70vh] bg-white flex flex-col items-center justify-center p-6 text-center gap-6">
        <p className="text-sm font-bold text-gray-500 max-w-[280px]">
          {english ? "This page could not be shown. Please try again." : "تعذر عرض هذه الصفحة. حاول مرة أخرى."}
        </p>
        <button onClick={() => window.location.assign("/")} className="px-8 py-3 bg-black text-white rounded-2xl font-bold text-sm">
          {english ? "Back to home" : "العودة للرئيسية"}
        </button>
      </div>
    );
  }
}
