import { cn } from "../utils";
import { Spinner } from "./spinner";

export function LoadingOverlay({ loading, className, text }: { loading: boolean; className?: string; text?: string }) {
  if (!loading) return null;
  return (
    <div className={cn("pointer-events-none absolute inset-x-0 top-12 bottom-0 z-10 flex items-center justify-center", className)}>
      <Spinner text={text} />
    </div>
  );
}
