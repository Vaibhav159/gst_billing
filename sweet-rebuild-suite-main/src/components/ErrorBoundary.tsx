import { Component, type ReactNode } from "react";
import { useRouteError } from "react-router-dom";
import { AlertCircle, RefreshCw } from "lucide-react";

interface Props { children: ReactNode; }
interface State { hasError: boolean; error?: Error; }

function ErrorCard({ message }: { message?: string }) {
  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-6">
      <div className="elevated-card rounded-2xl p-8 max-w-md text-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-destructive/10 border border-destructive/20 flex items-center justify-center mx-auto">
          <AlertCircle className="w-6 h-6 text-destructive" />
        </div>
        <h2 className="text-xl font-display font-bold text-foreground">Something went wrong</h2>
        <p className="text-sm text-muted-foreground">{message || "An unexpected error occurred."}</p>
        <button
          onClick={() => window.location.reload()}
          className="premium-btn-primary text-[13px] mx-auto"
        >
          <RefreshCw className="w-4 h-4" /> Reload App
        </button>
      </div>
    </div>
  );
}

/** The same card for an error the router catches, instead of its own default page. */
export function RouteErrorCard() {
  const error = useRouteError();
  return <ErrorCard message={error instanceof Error ? error.message : undefined} />;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return <ErrorCard message={this.state.error?.message} />;
    }
    return this.props.children;
  }
}
