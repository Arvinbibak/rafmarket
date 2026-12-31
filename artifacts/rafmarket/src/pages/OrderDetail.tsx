import { useParams } from 'wouter';
import { useGetOrder, getGetOrderQueryKey, useInitiatePayment, useCompletePayment, useCancelPayment } from '@workspace/api-client-react';
import { Link } from 'wouter';
import { useState } from 'react';
import { fetchWithAuth } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Package, MapPin, CreditCard, Plus, Minus, Trash2, Loader2 } from 'lucide-react';
import { format } from 'date-fns';

export default function OrderDetail() {
  const params = useParams();
  const id = params?.id;
  const queryClient = useQueryClient();
  const initiatePayment = useInitiatePayment();
  const completePayment = useCompletePayment();
  const cancelPayment = useCancelPayment();
  const [packageBusy, setPackageBusy] = useState<Record<number, boolean>>({});
  const [disputeReasons, setDisputeReasons] = useState<Record<number, string>>({});

  const [packageMessage, setPackageMessage] = useState('');
  const [showProductPicker, setShowProductPicker] = useState(false);
  const [availableProducts, setAvailableProducts] = useState<Array<{ id: number; name: string; price: number; stock: number; imageUrls?: string[] }>>([]);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [addQuantity, setAddQuantity] = useState(1);
  const [loadingProducts, setLoadingProducts] = useState(false);
  const [itemsBusy, setItemsBusy] = useState(false);
  const [itemsMessage, setItemsMessage] = useState('');
  const [paymentBusy, setPaymentBusy] = useState(false);
  const [paymentMessage, setPaymentMessage] = useState('');
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [retryViaPiAvailable, setRetryViaPiAvailable] = useState(false);


  const { data: order, isLoading } = useGetOrder(id || '', {
    query: { queryKey: getGetOrderQueryKey(id || ''), enabled: !!id }
  });



  const recoverOrCheckPayment = async () => {
    if (!id || recoveryBusy) return;
    setRecoveryBusy(true); setRetryViaPiAvailable(false); setPaymentMessage('Checking the previous payment directly with Pi...');
    try {
      const response = await fetchWithAuth('/api/payments/pi/recovery/' + id, { credentials: 'same-origin' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not check payment status.');
      if (data.status === 'paid') setPaymentMessage('Pi confirms this order is already paid.');
      else if (data.status === 'needs_completion' || data.status === 'submitted') {
        if (data.txid && data.paymentId) { await completePayment.mutateAsync({ data: { paymentId: data.paymentId, txid: data.txid, orderId: Number(id) } }); setPaymentMessage('Previous Pi payment recovered and confirmed.'); }
        else setPaymentMessage('Pi reports a submitted transaction but has not supplied its transaction ID. Check again shortly; do not pay again.');
      } else if (data.status === 'cancelled' || data.status === 'no_attempt') {
        setPaymentMessage('The previous attempt is cancelled or absent. You can now retry Pi payment.');
      } else if (data.status === 'not_submitted' && data.canRetryViaSdk) {
        setRetryViaPiAvailable(true);
        setPaymentMessage('Pi confirms no blockchain transaction was submitted. Retry through Pi Wallet; its SDK will retire the previous unsigned attempt.');
      }
      await queryClient.invalidateQueries({ queryKey: getGetOrderQueryKey(id) }); await queryClient.invalidateQueries();
    } catch (error) { setPaymentMessage(error instanceof Error ? error.message : 'Payment recovery failed. No new payment was created.'); }
    finally { setRecoveryBusy(false); }
  };
  const continuePiPayment = () => {
    if (!order) return;
    if (!window.Pi) {
      setPaymentMessage('Pi Wallet is not available. Open RAFMARKET inside Pi Browser and try again.');
      return;
    }
    setPaymentBusy(true);
    setPaymentMessage('Opening the official Pi payment approval...');
    const paymentData = {
      amount: order.total,
      memo: `RAFMARKET Order #${order.id}`,
      metadata: { orderId: order.id },
    };
    const callbacks = {
      onReadyForServerApproval: async (paymentId: string) => {
        setPaymentMessage('Verifying and approving payment with Pi...');
        try {
          await initiatePayment.mutateAsync({
            data: { orderId: order.id, amount: order.total, paymentId },
          });
        } catch (error) {
          setPaymentMessage(error instanceof Error ? error.message : 'Pi server approval failed.');
          throw error;
        }
      },
      onReadyForServerCompletion: async (paymentId: string, txid: string) => {
        try {
          setPaymentMessage('Completing and verifying your Pi transaction...');
          await completePayment.mutateAsync({
            data: { paymentId, txid, orderId: order.id },
          });
          setPaymentMessage('Payment successful. Your order is confirmed.');
          await queryClient.invalidateQueries({ queryKey: getGetOrderQueryKey(id || '') });
          await queryClient.invalidateQueries();
        } catch (error) {
          setPaymentMessage(error instanceof Error ? error.message : 'Pi transaction completion needs recovery.');
        } finally {
          setPaymentBusy(false);
        }
      },
      onCancel: async (paymentId: string) => {
        try {
          await cancelPayment.mutateAsync({ data: { paymentId, orderId: order.id } });
          setPaymentMessage('Payment was cancelled by Pi. You can try again.');
        } catch {
          setPaymentMessage('Pi has not confirmed cancellation yet. This order remains locked until the payment status is verified.');
        } finally {
          setPaymentBusy(false);
        }
      },
      onError: async (error: unknown, payment?: { identifier?: string }) => {
        console.error('Pi payment error:', error);
        let message = 'Payment needs recovery. Do not start another attempt until Pi confirms the previous attempt is cancelled.';
        if (payment?.identifier) {
          try {
            await cancelPayment.mutateAsync({ data: { paymentId: payment.identifier, orderId: order.id } });
            message = 'Pi confirmed cancellation. You can safely try again.';
          } catch {
            // Keep the order locked when Pi has not confirmed cancellation.
          }
        }
        setPaymentMessage(message);
        setPaymentBusy(false);
      },
    };
    try {
      window.Pi.createPayment(paymentData, callbacks);
    } catch (error) {
      setPaymentMessage(error instanceof Error ? error.message : 'Could not open Pi payment.');
      setPaymentBusy(false);
    }
  };

  const openProductPicker = async () => {
    setShowProductPicker(true);
    if (availableProducts.length > 0) return;
    setLoadingProducts(true);
    setItemsMessage('');
    try {
      const response = await fetch('/api/products?limit=100', { credentials: 'same-origin' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load products.');
      const products = Array.isArray(data.products) ? data.products : [];
      const available = products.filter((product: any) => product.status === 'active' && product.currency === 'Pi' && product.stock > 0);
      setAvailableProducts(available);
      if (available[0]?.id) setSelectedProductId(String(available[0].id));
    } catch (error) {
      setItemsMessage(error instanceof Error ? error.message : 'Could not load products.');
    } finally {
      setLoadingProducts(false);
    }
  };

  const updateOrderItem = async (productId: number, quantity: number) => {
    if (!id) return;
    setItemsBusy(true);
    setItemsMessage('');
    try {
      const response = await fetch(`/api/orders/${id}/items/${productId}`, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quantity }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not update order item.');
      await queryClient.invalidateQueries({ queryKey: getGetOrderQueryKey(id) });
      return true;
    } catch (error) {
      setItemsMessage(error instanceof Error ? error.message : 'Could not update order item.');
      return false;
    } finally {
      setItemsBusy(false);
    }
  };

  const removeOrderItem = async (productId: number) => {
    if (!id) return;
    setItemsBusy(true);
    setItemsMessage('');
    try {
      const response = await fetch(`/api/orders/${id}/items/${productId}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not remove product.');
      await queryClient.invalidateQueries({ queryKey: getGetOrderQueryKey(id) });
    } catch (error) {
      setItemsMessage(error instanceof Error ? error.message : 'Could not remove product.');
    } finally {
      setItemsBusy(false);
    }
  };

  const addSelectedProduct = async () => {
    const productId = Number(selectedProductId);
    if (!id || !Number.isInteger(productId) || productId <= 0) return;
    const existing = order?.items.find((item) => item.productId === productId);
    const saved = await updateOrderItem(productId, (existing?.quantity ?? 0) + addQuantity);
    if (saved) setShowProductPicker(false);
  };

  const packageAction = async (sellerOrderId: number, action: 'confirm-delivery' | 'dispute') => {
    const reason = disputeReasons[sellerOrderId]?.trim() ?? '';
    if (action === 'dispute' && reason.length < 10) {
      setPackageMessage('Please explain the problem in at least 10 characters.');
      return;
    }

    setPackageBusy((current) => ({ ...current, [sellerOrderId]: true }));
    setPackageMessage('');
    try {
      const response = await fetch(`/api/seller-orders/${sellerOrderId}/${action}`, {
        credentials: 'same-origin',
        method: 'POST',
        headers: {
          ...(action === 'dispute' ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(action === 'dispute' ? { body: JSON.stringify({ reason }) } : {}),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not update package.');
      setPackageMessage(data.message || 'Package updated.');
      await queryClient.invalidateQueries({ queryKey: getGetOrderQueryKey(id || '') });
    } catch (error) {
      setPackageMessage(error instanceof Error ? error.message : 'Could not update package.');
    } finally {
      setPackageBusy((current) => ({ ...current, [sellerOrderId]: false }));
    }
  };

  if (isLoading) {
    return (
      <div className="container mx-auto px-4 py-12 max-w-4xl space-y-8">
        <div className="h-8 bg-muted w-32 animate-pulse mb-8" />
        <div className="h-48 bg-muted w-full animate-pulse border border-border" />
        <div className="h-64 bg-muted w-full animate-pulse border border-border" />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="container mx-auto px-4 py-24 text-center">
        <h1 className="text-2xl font-medium mb-4">Order not found</h1>
        <Link href="/orders" className="text-primary hover:underline">Back to orders</Link>
      </div>
    );
  }

  const hasActivePaymentAttempt = ['pending', 'approved'].includes((order as any).paymentStatus ?? '');

  return (
    <div className="container mx-auto px-4 py-12 max-w-4xl">
      <Link href="/orders" className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground mb-8 transition-colors">
        <ChevronLeft className="w-4 h-4 mr-1" /> Back to Orders
      </Link>

      <div className="flex flex-col md:flex-row justify-between items-start md:items-end gap-4 mb-8">
        <div>
          <h1 className="text-3xl font-medium tracking-tight mb-2">
            Order #{order.id.toString().padStart(6, '0')}
          </h1>
          <p className="text-muted-foreground">
            Placed on {format(new Date(order.createdAt), 'MMMM d, yyyy')}
          </p>
        </div>
        <div className="px-4 py-2 bg-muted text-foreground font-medium uppercase tracking-wider text-sm border border-border">
          Status: <span className="text-primary ml-1">{order.status}</span>
        </div>
      </div>


      {order.status === 'pending' && (
        <div className="mb-6 rounded-lg border border-primary/30 bg-primary/5 p-4 sm:p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="font-semibold">{hasActivePaymentAttempt ? 'An existing Pi payment attempt needs recovery' : 'Payment is not complete'}</p>
              <p className="text-sm text-muted-foreground mt-1">
                {hasActivePaymentAttempt
                  ? 'A Pi payment attempt is already recorded for this order. To prevent a duplicate charge, RAFMARKET has disabled a second attempt until Pi confirms the previous one is cancelled or completed.'
                  : 'Continue this order through the official Pi Wallet approval. RAFMARKET never asks for your 24-word wallet passphrase.'}
              </p>
            </div>
            {hasActivePaymentAttempt && (
              <div className="flex flex-col sm:flex-row gap-2">
                <button type="button" onClick={recoverOrCheckPayment} disabled={recoveryBusy}
                  className="inline-flex items-center justify-center gap-2 rounded-md border border-primary px-5 py-3 text-sm font-semibold disabled:opacity-50">
                  {recoveryBusy ? 'Checking Pi...' : 'Recover / Check Previous Payment'}
                </button>
                {retryViaPiAvailable && (
                  <button type="button" onClick={continuePiPayment} disabled={paymentBusy}
                    className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground disabled:opacity-50">
                    {paymentBusy ? 'Opening Pi Wallet...' : 'Retry via Pi Wallet'}
                  </button>
                )}
              </div>
            )}
            {!hasActivePaymentAttempt && (
              <button type="button" onClick={continuePiPayment} disabled={paymentBusy}
                className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-5 py-3 text-sm font-semibold text-primary-foreground disabled:opacity-50">
                {paymentBusy ? <><span className="animate-spin">◌</span> {paymentMessage || 'Opening Pi...'}</> : <><CreditCard className="w-4 h-4" /> Continue Pi Payment</>}
              </button>
            )}
          </div>
          {paymentMessage && <p className="mt-3 text-sm text-muted-foreground" role="status">{paymentMessage}</p>}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-8 mb-12">
        <div className="bg-card border border-border p-6">
          <div className="flex items-center gap-3 mb-4 text-muted-foreground">
            <MapPin className="w-5 h-5" />
            <h3 className="font-medium text-foreground">Shipping Address</h3>
          </div>
          <p className="text-sm leading-relaxed whitespace-pre-wrap">
            {order.shippingAddress || 'No shipping address provided.'}
          </p>
        </div>

        <div className="bg-card border border-border p-6">
          <div className="flex items-center gap-3 mb-4 text-muted-foreground">
            <CreditCard className="w-5 h-5" />
            <h3 className="font-medium text-foreground">Payment Method</h3>
          </div>
          <p className="text-sm font-medium mb-1">Pi Network</p>
          {order.piTxid ? (
            <p className="text-xs font-mono text-muted-foreground break-all bg-muted p-2 mt-2">
              TX: {order.piTxid}
            </p>
          ) : (
            <p className="text-sm text-yellow-600">Pending payment</p>
          )}
        </div>

        <div className="bg-card border border-border p-6 bg-primary/5 border-primary/20">
          <div className="flex items-center gap-3 mb-4 text-primary">
            <Package className="w-5 h-5" />
            <h3 className="font-medium text-foreground">Order Summary</h3>
          </div>
          <div className="space-y-2 text-sm mb-4">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Items Total</span>
              <span className="font-mono">{order.total} π</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Shipping</span>
              <span className="font-mono">0 π</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">RAFMARKET buyer fee</span>
              <span className="font-mono">0 π</span>
            </div>
          </div>
          <div className="border-t pt-4 flex justify-between font-medium text-lg">
            <span>Total</span>
            <span className="font-mono text-primary font-bold">{order.total} π</span>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">Pi Network may charge a separate network fee. RAFMARKET does not add a buyer fee.</p>
        </div>
      </div>

      <div className="bg-card border border-border mb-8">
        <div className="p-6 border-b border-border bg-muted/20">
          <h2 className="text-xl font-medium tracking-tight">Seller Packages</h2>
          <p className="text-sm text-muted-foreground mt-1">Each seller's items and amount are tracked separately.</p>
          <p className="text-xs text-muted-foreground mt-1">Confirming delivery only records receipt; it does not send a seller payout.</p>
        </div>
        {packageMessage && <p className="px-6 pt-4 text-sm text-muted-foreground" role="status">{packageMessage}</p>}
        {order.sellerOrders && order.sellerOrders.length > 0 ? (
          <div className="divide-y divide-border">
            {order.sellerOrders.map((sellerOrder) => (
              <div key={sellerOrder.id} className="p-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="font-medium">
                      {sellerOrder.sellerUsername ? `@${sellerOrder.sellerUsername}` : `Seller #${sellerOrder.sellerId}`}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {sellerOrder.items.length} item(s) · Package #{sellerOrder.id}
                    </p>
                    {sellerOrder.trackingNumber && (
                      <p className="text-sm text-muted-foreground mt-1">
                        Tracking: {sellerOrder.shippingCarrier ? `${sellerOrder.shippingCarrier} · ` : ''}{sellerOrder.trackingNumber}
                      </p>
                    )}
                    {sellerOrder.disputeResolution && (
                      <p className="text-xs text-muted-foreground mt-1">Admin decision: {sellerOrder.disputeResolution.replaceAll('_', ' ')}</p>
                    )}
                  </div>
                  <div className="sm:text-right">
                    <p className="font-mono font-bold">{sellerOrder.subtotal} {sellerOrder.currency === 'Pi' ? 'π' : sellerOrder.currency}</p>
                    <p className="text-xs text-muted-foreground uppercase">{sellerOrder.status}</p>
                    <p className="text-xs mt-1 font-medium text-primary">
                      {sellerOrder.escrowStatus === 'held' ? 'Funds held by RAFMARKET' :
                       sellerOrder.escrowStatus === 'release_requested' ? 'Delivery confirmed · payout awaiting review' :
                       sellerOrder.escrowStatus === 'released' ? 'Seller payout confirmed' :
                       sellerOrder.escrowStatus === 'disputed' ? 'Funds held · dispute under review' :
                       sellerOrder.escrowStatus === 'refund_requested' ? 'Refund decision recorded · funds still held' :
                       sellerOrder.escrowStatus === 'refunded' ? 'Buyer refund confirmed' :
                       sellerOrder.escrowStatus === 'legacy_untracked' ? 'Legacy order · escrow record unavailable' :
                       'Escrow status: ' + String(sellerOrder.escrowStatus || 'pending').replaceAll('_', ' ')}
                    </p>
                  </div>
                </div>

                {sellerOrder.status === 'shipped' && (
                  <button
                    type="button"
                    onClick={() => packageAction(sellerOrder.id, 'confirm-delivery')}
                    disabled={!!packageBusy[sellerOrder.id]}
                    className="mt-4 rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50"
                  >
                    {packageBusy[sellerOrder.id] ? 'Saving...' : 'Confirm delivery'}
                  </button>
                )}

                {['paid', 'processing', 'shipped', 'delivered'].includes(sellerOrder.status) && (
                  <div className="mt-4 space-y-2">
                    <textarea
                      value={disputeReasons[sellerOrder.id] ?? ''}
                      onChange={(event) => setDisputeReasons((current) => ({ ...current, [sellerOrder.id]: event.target.value }))}
                      rows={2}
                      maxLength={2000}
                      placeholder="Describe a problem with this package (at least 10 characters)..."
                      className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => packageAction(sellerOrder.id, 'dispute')}
                      disabled={!!packageBusy[sellerOrder.id]}
                      className="rounded-md border border-destructive/40 px-4 py-2 text-sm text-destructive disabled:opacity-50"
                    >
                      Open a dispute
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="p-6 text-sm text-muted-foreground">Seller breakdown is not available for this older order.</p>
        )}
      </div>


      {order.status === 'pending' && (
        <section className="bg-card border border-border mb-8">
          <div className="p-5 sm:p-6 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Edit unpaid order</h2>
              <p className="text-sm text-muted-foreground mt-1">Add products or change quantities before starting Pi payment.</p>
            </div>
            <button type="button" onClick={openProductPicker} disabled={itemsBusy || loadingProducts}
              className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground disabled:opacity-50">
              <Plus className="w-4 h-4" /> Add products
            </button>
          </div>
          {itemsMessage && <p className="px-5 sm:px-6 pt-4 text-sm text-destructive" role="status">{itemsMessage}</p>}
          {showProductPicker && (
            <div className="p-5 sm:p-6 border-b border-border space-y-3">
              {loadingProducts ? (
                <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Loading products...</p>
              ) : availableProducts.length === 0 ? (
                <p className="text-sm text-muted-foreground">No available Pi products found.</p>
              ) : (
                <div className="flex flex-col sm:flex-row gap-3">
                  <select value={selectedProductId} onChange={(event) => setSelectedProductId(event.target.value)}
                    className="min-w-0 flex-1 h-11 rounded-md border border-border bg-background px-3 text-sm">
                    {availableProducts.map((product) => (
                      <option key={product.id} value={String(product.id)}>
                        {product.name} · {product.price} π · Stock {product.stock}
                      </option>
                    ))}
                  </select>
                  <div className="flex items-center gap-2">
                    <label className="text-sm text-muted-foreground" htmlFor="add-order-quantity">Qty</label>
                    <input id="add-order-quantity" type="number" min="1" max="99" value={addQuantity}
                      onChange={(event) => setAddQuantity(Math.max(1, Math.min(99, Number(event.target.value) || 1)))}
                      className="w-20 h-11 rounded-md border border-border bg-background px-3 text-sm" />
                    <button type="button" onClick={addSelectedProduct} disabled={itemsBusy || !selectedProductId}
                      className="h-11 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50">
                      {itemsBusy ? 'Saving...' : 'Add to order'}
                    </button>
                    <button type="button" onClick={() => setShowProductPicker(false)} className="h-11 rounded-md border border-border px-3 text-sm">Close</button>
                  </div>
                </div>
              )}
            </div>
          )}
          <div className="p-5 sm:p-6 space-y-3">
            {order.items.map((item) => (
              <div key={item.productId} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-md border border-border p-3">
                <div className="min-w-0">
                  <p className="font-medium truncate">{item.productName}</p>
                  <p className="text-xs text-muted-foreground">{item.price} π each · {item.price * item.quantity} π</p>
                </div>
                <div className="flex items-center justify-between sm:justify-end gap-2">
                  <div className="flex items-center border border-border rounded-md h-9">
                    <button type="button" aria-label="Decrease quantity" disabled={itemsBusy || item.quantity <= 1}
                      onClick={() => updateOrderItem(item.productId, item.quantity - 1)}
                      className="w-9 h-full flex items-center justify-center disabled:opacity-40"><Minus className="w-3.5 h-3.5" /></button>
                    <span className="w-8 text-center text-sm tabular-nums">{item.quantity}</span>
                    <button type="button" aria-label="Increase quantity" disabled={itemsBusy}
                      onClick={() => updateOrderItem(item.productId, item.quantity + 1)}
                      className="w-9 h-full flex items-center justify-center disabled:opacity-40"><Plus className="w-3.5 h-3.5" /></button>
                  </div>
                  <button type="button" disabled={itemsBusy || order.items.length === 1}
                    onClick={() => removeOrderItem(item.productId)}
                    title={order.items.length === 1 ? 'An order must keep at least one product' : 'Remove product'}
                    className="h-9 w-9 inline-flex items-center justify-center rounded-md border border-destructive/30 text-destructive disabled:opacity-30">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
          <div className="px-5 sm:px-6 py-4 border-t border-border flex items-center justify-between">
            <span className="text-sm text-muted-foreground">Updated order total</span>
            <strong className="font-mono text-lg text-primary">{order.total} π</strong>
          </div>
        </section>
      )}

      <div className="bg-card border border-border">
        <div className="p-6 border-b border-border bg-muted/20">
          <h2 className="text-xl font-medium tracking-tight">Order Items</h2>
        </div>
        <div className="divide-y divide-border">
          {order.items.map((item, idx) => (
            <div key={idx} className="p-6 flex flex-col sm:flex-row gap-6">
              <div className="w-20 h-20 bg-muted shrink-0">
                {item.imageUrl ? (
                  <img src={item.imageUrl} alt="" className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-xs text-muted-foreground">No img</div>
                )}
              </div>
              <div className="flex-1 flex flex-col justify-center">
                <Link href={`/products/${item.productId}`} className="font-medium text-lg hover:text-primary transition-colors mb-1">
                  {item.productName}
                </Link>
                <p className="text-sm text-muted-foreground">Qty: {item.quantity}</p>
              </div>
              <div className="flex items-center">
                <span className="font-mono font-bold">{item.price * item.quantity} π</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
