import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { User, useGetMe, getGetMeQueryKey } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  login: (token: string, user: User) => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  // The HttpOnly cookie is intentionally inaccessible to JavaScript.
  // Validate it with /auth/me on initial load instead of reading localStorage.
  const [hasSession, setHasSession] = useState(true);
  const queryClient = useQueryClient();

  const { data: user, isLoading: isUserLoading, error } = useGetMe({
    query: {
      enabled: hasSession,
      queryKey: getGetMeQueryKey(),
      retry: false,
    }
  });

  const login = (_token: string, newUser: User) => {
    // The server has already set the HttpOnly cookie on the login response.
    setHasSession(true);
    queryClient.setQueryData(getGetMeQueryKey(), newUser);
  };

  const logout = () => {
    void fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
    }).catch(() => undefined);
    setHasSession(false);
    queryClient.setQueryData(getGetMeQueryKey(), null);
  };

  useEffect(() => {
    if (error) logout();
  }, [error]);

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
