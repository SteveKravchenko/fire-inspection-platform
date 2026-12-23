'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { ApiError } from '@/lib/api';

const ToastContext = createContext<(message: string) => void>(() => undefined);
/** Confirms a finished action, in the words of the button that started it. */
export const useToast = () => useContext(ToastContext);

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            // Only a failure that may pass by itself is worth repeating.
            retry: (count, error) =>
              count < 2 && (!(error instanceof ApiError) || error.status === 0 || error.status >= 500),
          },
        },
      }),
  );
  const [toast, setToast] = useState<{ id: number; message: string } | null>(null);
  const show = useCallback((message: string) => {
    const id = Date.now();
    setToast({ id, message });
    setTimeout(() => setToast((current) => (current?.id === id ? null : current)), 5000);
  }, []);
  return (
    <QueryClientProvider client={client}>
      <ToastContext value={show}>
        {children}
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-x-0 bottom-6 z-50 flex justify-center px-4 print:hidden"
        >
          {toast && <p className="bg-ink text-white rounded-md px-4 py-3 shadow-lg">{toast.message}</p>}
        </div>
      </ToastContext>
    </QueryClientProvider>
  );
}
