import React, { createContext, useContext, useEffect, useRef, useState, ReactNode } from 'react';
import { User, useGetMe, getGetMeQueryKey, setAuthTokenGetter } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  login: (user: User, sessionToken: string) => void;
  logout: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  // Keep the RAFMARKET session JWT in memory only. Never persist it in localStorage/sessionStorage.
  const sessionTokenRef = useRef<string | null>(null);
  const [hasSession, setHasSession] = useState(true);
  const queryClient = useQueryClient();

  useEffect(() => {
    setAuthTokenGetter(() => sessionTokenRef.current);
    return () => setAuthTokenGetter(null);
  }, []);

  const { data: user, isLoading: isUserLoading } = useGetMe({
    query: {
      enabled: hasSession,
      queryKey: getGetMeQueryKey(),
      retry: false,
    }
  });

  const login = (newUser: User, sessionToken: string) => {
    sessionTokenRef.current = sessionToken;
    setHasSession(true);
    queryClient.setQueryData(getGetMeQueryKey(), newUser);
  };

  const logout = async (): Promise<boolean> => {
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
      });

      if (!response.ok) return false;

      sessionTokenRef.current = null;
      setHasSession(false);
      queryClient.setQueryData(getGetMeQueryKey(), null);
      return true;
    } catch {
      return false;
    }
  };

  return (
    <AuthContext.Provider value={{ user: user || null, isLoading: hasSession && isUserLoading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
}
