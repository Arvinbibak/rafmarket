CREATE TABLE IF NOT EXISTS public.escrow_ledger (
  id serial PRIMARY KEY,
  seller_order_id integer NOT NULL REFERENCES public.seller_orders(id),
  order_id integer NOT NULL REFERENCES public.orders(id),
  seller_id integer NOT NULL REFERENCES public.users(id),
  currency text NOT NULL DEFAULT 'Pi',
  gross_amount numeric(18,6) NOT NULL,
  commission_percent numeric(8,4) NOT NULL,
  commission_amount numeric(18,6) NOT NULL,
  seller_amount numeric(18,6) NOT NULL,
  status text NOT NULL DEFAULT 'held',
  buyer_confirmed_at timestamptz,
  release_requested_at timestamptz,
  release_payment_id text,
  release_txid text,
  released_at timestamptz,
  refund_payment_id text,
  refund_txid text,
  refunded_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT escrow_ledger_seller_order_unique UNIQUE (seller_order_id),
  CONSTRAINT escrow_ledger_amounts_nonnegative CHECK (
    gross_amount >= 0 AND commission_amount >= 0 AND seller_amount >= 0
  ),
  CONSTRAINT escrow_ledger_status_check CHECK (
    status IN (
      'held', 'release_requested', 'release_submitted', 'released',
      'refund_requested', 'refund_submitted', 'refunded', 'disputed', 'manual_review'
    )
  )
);

CREATE INDEX IF NOT EXISTS escrow_ledger_status_idx ON public.escrow_ledger(status);
CREATE INDEX IF NOT EXISTS escrow_ledger_seller_idx ON public.escrow_ledger(seller_id);
