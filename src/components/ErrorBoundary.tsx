import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Boflix UI error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#050b14] px-6 text-slate-100">
          <div className="w-full max-w-md rounded-2xl border border-[#0ea5e9]/30 bg-[#0b1729] p-8 text-center">
            <h1 className="font-display text-xl font-semibold text-white">
              Something went wrong
            </h1>
            <p className="mt-2 text-sm text-slate-400">
              {this.state.message || 'Please reload to restore playback and catalog browsing.'}
            </p>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                window.location.reload();
              }}
              className="mt-6 inline-flex min-h-[44px] items-center rounded-lg bg-[#0ea5e9] text-[#04101d] transition-colors hover:bg-[#38bdf8]"
            >
              Reload Boflix
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
