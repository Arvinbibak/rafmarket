import React, { createContext, useContext, useState, ReactNode } from 'react';
import { User, useGetMe, getGetMeQueryKey } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  login: (user: User) => void;
  logout: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  // The HttpOnly cookie is intentionally inaccessible to JavaScript.
  // Validate it with /auth/me on initial load instead of reading localStorage.
  const [hasSession, setHasSession] = useState(true);
  const queryClient = useQueryClient();

  const { data: user, isLoading: isUserLoading } = useGetMe({
    query: {
      enabled: hasSession,
      queryKey: getGetMeQueryKey(),
      retry: false,
    }
  });

  const login = (newUser: User) => {
    // The server has already set the HttpOnly cookie on the login response.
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
