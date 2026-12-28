import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { useAuth } from '@/contexts/AuthContext';
import { useAuthenticateWithPi, useCompletePayment } from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Loader2, ShieldCheck } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';

export default function Auth() {
  const { user, login } = useAuth();
  const [, setLocation] = useLocation();
  const authenticateWithPi = useAuthenticateWithPi();
  const completePayment = useCompletePayment();
  const { toast } = useToast();
  const redirectParam = new URLSearchParams(window.location.search).get('redirect');
  const postAuthPath = redirectParam && redirectParam.startsWith('/') && !redirectParam.startsWith('//') ? redirectParam : '/';
  const [isSdkLoading, setIsSdkLoading] = useState(false);
  const [isSdkReady, setIsSdkReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const initializePiSdk = async () => {
      try {
        if (!window.Pi) throw new Error('Pi SDK not loaded');
        // Sandbox is enabled only for the isolated Testnet Preview build. Production must use live Mainnet mode.
        const sandbox = import.meta.env.VITE_PI_SANDBOX === 'true';
        await window.Pi.init({ version: '2.0', sandbox });
        if (!cancelled) setIsSdkReady(true);
      } catch (error) {
        console.error('Pi SDK initialization failed:', error);
        if (!cancelled) setAuthError('Pi SDK could not be initialized. Reopen RAFMARKET inside Pi Browser and try again.');
      }
    };
    void initializePiSdk();
    return () => { cancelled = true; };
  }, []);

  const [pendingPayment, setPendingPayment] = useState<any>(null);
  const [isRecoveringPayment, setIsRecoveringPayment] = useState(false);

  useEffect(() => {
    if (user && !pendingPayment) {
      setLocation(postAuthPath);
    }
  }, [user, pendingPayment, setLocation, postAuthPath]);

  const handleRecoverIncompletePayment = async () => {
    if (!pendingPayment || isRecoveringPayment) return;
    const paymentId = typeof pendingPayment?.identifier === 'string' ? pendingPayment.identifier : '';
    const txid = typeof pendingPayment?.transaction?.txid === 'string' ? pendingPayment.transaction.txid : '';
    if (!paymentId || !txid) {
      toast({
        title: 'Payment needs review',
        description: 'Pi has not supplied a transaction ID yet. Nothing was changed. Please wait and check again later.',
        variant: 'destructive'
      });
      return;
    }

    setIsRecoveringPayment(true);
    try {
      const orderId = Number(pendingPayment?.metadata?.orderId);
      await completePayment.mutateAsync({
        data: {
          paymentId,
          txid,
          ...(Number.isInteger(orderId) && orderId > 0 ? { orderId } : {})
        }
      });
      setPendingPayment(null);
      toast({
        title: 'Payment recovery confirmed',
        description: 'The server verified the payment with Pi and updated the order.'
      });
    } catch (error) {
      // Do not log the SDK payment object or any access token/payment payload.
      console.error('Incomplete Pi payment recovery failed.');
      toast({
        title: 'Payment remains unresolved',
        description: 'The server could not confirm final payment status with Pi. Do not start another payment for this order.',
        variant: 'destructive'
      });
    } finally {
      setIsRecoveringPayment(false);
    }
  };

  const handlePiLogin = async () => {
    try {
      setAuthError(null);
      setIsSdkLoading(true);
      if (!isSdkReady || !window.Pi) {
        throw new Error('Pi SDK is not ready yet. Please wait a moment and try again.');
      }

      // Pi may report an interrupted payment during authentication.
      // Capture it for explicit user review; never complete it automatically on login.
      let foundIncompletePayment: any = null;
      const onIncompletePaymentFound = (payment: any) => {
        foundIncompletePayment = payment;
        setPendingPayment(payment);
      };

      const authResults = await window.Pi.authenticate(
        ['username', 'payments'],
        onIncompletePaymentFound
      );

      const authResult = await authenticateWithPi.mutateAsync({
        data: { accessToken: authResults.accessToken }
      });

      login(authResult.user, authResult.sessionToken);
      // Keep the user on this screen when Pi reported an interrupted payment,
      // so the explicit recovery review is not lost during navigation.
      if (!foundIncompletePayment) setLocation(postAuthPath);
    } catch (err) {
      console.error('Pi auth error:', err);
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed. Please try again.');
    } finally {
      setIsSdkLoading(false);
    }
  };

  const isLoading = isSdkLoading || authenticateWithPi.isPending;
  const canConnect = isSdkReady && !isLoading;

  return (
    <div className="min-h-[100dvh] flex flex-col lg:flex-row bg-background">
      {/* Left side - Branding */}
      <div className="lg:flex-1 bg-secondary text-secondary-foreground flex flex-col justify-between p-8 lg:p-24 relative overflow-hidden">
        <div className="relative z-10">
          <div className="font-sans font-bold text-3xl tracking-tighter mb-12">
            RAF<span className="text-primary">MARKET</span>
          </div>
          <h1 className="text-4xl lg:text-6xl font-light leading-tight tracking-tight max-w-lg mb-6">
            The standard for <br/>
            <span className="font-medium text-primary">Pi Network</span> commerce.
          </h1>
          <p className="text-lg text-secondary-foreground/70 max-w-md">
            Discover premium goods, trade with confidence, and experience the true value of your Pi.
          </p>
        </div>
        
        {/* Abstract shapes / decor */}
        <div className="absolute -bottom-32 -left-32 w-96 h-96 bg-primary/20 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute top-1/4 -right-32 w-80 h-80 bg-primary/10 rounded-full blur-3xl pointer-events-none" />
      </div>

      {/* Right side - Login */}
      <div className="lg:w-[480px] w-full flex items-center justify-center p-8 lg:p-12 border-l bg-card">
        <div className="w-full max-w-sm space-y-8">
          <div className="space-y-2 text-center">
            <h2 className="text-3xl font-medium tracking-tight text-foreground">Welcome back</h2>
            <p className="text-muted-foreground">Sign in to your account to continue</p>
          </div>

          <div className="space-y-4">
            <Button 
              size="lg" 
              className="w-full h-14 text-base font-medium bg-primary text-primary-foreground hover:bg-primary/90 rounded-none group"
              onClick={handlePiLogin}
              disabled={!canConnect}
            >
              {isLoading ? (
                <Loader2 className="w-5 h-5 mr-2 animate-spin" />
              ) : (
                <ShieldCheck className="w-5 h-5 mr-2 group-hover:scale-110 transition-transform" />
              )}
              {isLoading ? 'Connecting...' : isSdkReady ? 'Connect with Pi' : 'Preparing Pi...'}
            </Button>
            
            {pendingPayment && (
              <div className="space-y-3 rounded-md border border-amber-500/40 p-3 text-sm">
                <p className="font-medium">An incomplete Pi payment was found.</p>
                <p className="text-muted-foreground">
                  Signing in does not complete this payment. Review it only when you are ready.
                  If Pi has not provided a transaction ID, wait and check again later.
                </p>
                <Button
                  type="button"
                  className="w-full"
                  variant="outline"
                  onClick={handleRecoverIncompletePayment}
                  disabled={isRecoveringPayment || !pendingPayment?.identifier || !pendingPayment?.transaction?.txid}
                >
                  {isRecoveringPayment ? 'Checking payment with Pi...' : 'Review and recover this payment'}
                </Button>
              </div>
            )}

            {(authError || authenticateWithPi.isError) && (
              <p className="text-sm text-destructive text-center">
                {authError || 'Failed to authenticate. Please try again.'}
              </p>
            )}
          </div>
          
          <div className="text-center">
            <p className="text-xs text-muted-foreground">
              By connecting, you agree to our <a href="/terms" className="underline hover:text-primary">Terms of Service</a> and <a href="/privacy" className="underline hover:text-primary">Privacy Policy</a>.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
