import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Route, Switch, Router as WouterRouter } from 'wouter';
import { useEffect, useState } from 'react';
import { AuthProvider } from '@/contexts/AuthContext';
import MainLayout from '@/components/layout/MainLayout';

import Home from '@/pages/Home';
import Auth from '@/pages/Auth';
import Products from '@/pages/Products';
import ProductDetail from '@/pages/ProductDetail';
import Cart from '@/pages/Cart';
import Orders from '@/pages/Orders';
import OrderDetail from '@/pages/OrderDetail';
import Admin from '@/pages/Admin';
import SellerOrders from '@/pages/SellerOrders';
import SellerProducts from '@/pages/SellerProducts';
import NotFound from '@/pages/not-found';
import { PrivacyPolicy, TermsOfService } from '@/pages/Legal';

const queryClient = new QueryClient();

function SessionDiagnostic() {
  const [result, setResult] = useState('Checking session...');
  const [loading, setLoading] = useState(false);

  const checkSession = async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/auth/session-diagnostic', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const data = await response.json();
      setResult(JSON.stringify({ httpStatus: response.status, ...data }, null, 2));
    } catch {
      setResult('Diagnostic request failed. Check the app connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void checkSession();
  }, []);

  return (
    <main className="min-h-screen p-6">
      <h1 className="text-xl font-semibold">Temporary session diagnostic</h1>
      <p className="my-3 text-sm">This check never displays or sends your cookie or Pi access token.</p>
      <pre className="whitespace-pre-wrap break-words rounded-md border p-3 text-sm">{result}</pre>
      <button className="mt-4 rounded-md border px-4 py-2" onClick={() => void checkSession()} disabled={loading}>
        {loading ? 'Checking...' : 'Check again'}
      </button>
    </main>
  );
}

function Router() {
  return (
    <Switch>
      <Route path="/auth" component={Auth} />
      <Route path="/privacy" component={PrivacyPolicy} />
      <Route path="/terms" component={TermsOfService} />
      <Route path="/session-diagnostic" component={SessionDiagnostic} />
      
      {/* Routes that use the MainLayout */}
      <Route>
        <MainLayout>
          <Switch>
            <Route path="/" component={Home} />
            <Route path="/products" component={Products} />
            <Route path="/products/:id" component={ProductDetail} />
            <Route path="/cart" component={Cart} />
            <Route path="/orders" component={Orders} />
            <Route path="/orders/:id" component={OrderDetail} />
            <Route path="/seller/orders" component={SellerOrders} />
            <Route path="/seller/products" component={SellerProducts} />
            <Route path="/admin" component={Admin} />
            <Route component={NotFound} />
          </Switch>
        </MainLayout>
      </Route>
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <TooltipProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
            <Router />
          </WouterRouter>
          <Toaster />
        </TooltipProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

export default App;
