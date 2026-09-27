import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, Card, CardContent, CardDescription, CardTitle } from "@extensionstart/ui";

interface ErrorBoundaryProps {
  children: ReactNode;
  /**
   * What a crash renders instead of the recovery card. The content script
   * passes null: on someone's web page a crash must leave the page alone
   * (the card's Reload would reload their page).
   */
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/** The last-resort guard around a surface: a crash renders a recovery card, not a blank popup. */
export default class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Surface crashed:", error, info.componentStack);
  }

  override render() {
    if (this.state.error === null) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4">
        <Card className="w-full max-w-sm">
          <CardContent className="space-y-3 pt-6">
            <CardTitle>Something went wrong</CardTitle>
            <CardDescription>
              The view crashed unexpectedly. Reloading usually fixes it, and your data is safe.
            </CardDescription>
            <Button className="w-full" onClick={() => window.location.reload()}>
              Reload
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }
}
