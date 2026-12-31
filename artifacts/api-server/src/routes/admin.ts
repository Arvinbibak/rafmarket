import { Router, type IRouter } from "express";
import { db, ordersTable, platformSettingsTable, productsTable, usersTable, escrowLedgerTable, sellerOrdersTable } from "@workspace/db";
import { eq, and, sql, desc } from "drizzle-orm";
import { requireAuth, requireAdmin } from "../middlewares/auth.js";

const router: IRouter = Router();

// GET /admin/stats
router.get("/admin/stats", requireAuth, requireAdmin, async (_req, res): Promise<void> => {
  const [totalUsers, totalProducts, totalOrders, revenueResult, pendingOrders, activeProducts, recentOrderRows, statusCounts] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(usersTable),
    db.select({ count: sql<number>`count(*)::int` }).from(productsTable),
    db.select({ count: sql<number>`count(*)::int` }).from(ordersTable),
    db.select({ total: sql<number>`coalesce(sum(total::numeric), 0)::float` }).from(ordersTable).where(and(eq(ordersTable.status, "paid"), eq(ordersTable.currency, "Pi"))),
    db.select({ count: sql<number>`count(*)::int` }).from(ordersTable).where(eq(ordersTable.status, "pending")),
    db.select({ count: sql<number>`count(*)::int` }).from(productsTable).where(eq(productsTable.status, "active")),
    db.select({ order: ordersTable, buyerUsername: usersTable.piUsername })
      .from(ordersTable)
      .leftJoin(usersTable, eq(ordersTable.userId, usersTable.id))
      .orderBy(desc(ordersTable.createdAt))
      .limit(5),
    db.select({
      status: ordersTable.status,
      count: sql<number>`count(*)::int`,
    }).from(ordersTable).groupBy(ordersTable.status),
  ]);

  // Revenue by day (last 7 days)
  const revenueByDay = await db.execute(sql`
    SELECT
      to_char(created_at, 'YYYY-MM-DD') as date,
      coalesce(sum(total::numeric), 0)::float as revenue,
      count(*)::int as orders
    FROM orders
    WHERE status = 'paid'
      AND currency = 'Pi'
      AND created_at >= now() - interval '30 days'
    GROUP BY date
    ORDER BY date
  `);

  const recentOrders = recentOrderRows.map(({ order, buyerUsername }) => ({
    id: order.id,
    userId: order.userId,
    buyerUsername: buyerUsername ?? null,
    items: order.items,
    total: parseFloat(order.total),
    currency: order.currency,
    status: order.status,
    piPaymentId: order.piPaymentId,
    piTxid: order.piTxid,
    shippingAddress: order.shippingAddress,
    notes: order.notes,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  }));

  res.json({
    totalUsers: totalUsers[0].count,
    totalProducts: totalProducts[0].count,
    totalOrders: totalOrders[0].count,
    totalRevenue: revenueResult[0].total,
    pendingOrders: pendingOrders[0].count,
    activeProducts: activeProducts[0].count,
    recentOrders,
    ordersByStatus: statusCounts,
    revenueByDay: revenueByDay.rows as Array<{ date: string; revenue: number; orders: number }>,
  });
});

// GET /admin/orders
router.get("/admin/orders", requireAuth, requireAdmin, async (req, res): Promise<void> => {
  const { status } = req.query as { status?: string };

  let rows = await db.select({ order: ordersTable, buyerUsername: usersTable.piUsername })
    .from(ordersTable)
    .leftJoin(usersTable, eq(ordersTable.userId, usersTable.id))
    .orderBy(desc(ordersTable.createdAt));
  if (status) rows = rows.filter(({ order }) => order.status === status);

  res.json(rows.map(({ order, buyerUsername }) => ({
    id: order.id,
    userId: order.userId,
    buyerUsername: buyerUsername ?? null,
    items: order.items,
    total: parseFloat(order.total),
    currency: order.currency,
    status: order.status,
    piPaymentId: order.piPaymentId,
    piTxid: order.piTxid,
    shippingAddress: order.shippingAddress,
    notes: order.notes,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  })));
});

// GET /admin/users
router.get("/admin/users", requireAuth, requireAdmin, async (_req, res): Promise<void> => {
  const users = await db.select().from(usersTable).orderBy(desc(usersTable.createdAt));
  res.json(users.map((u) => ({
    id: u.id,
    piUsername: u.piUsername,
    piUid: u.piUid,
    displayName: u.displayName,
    avatarUrl: u.avatarUrl,
    role: u.role,
    createdAt: u.createdAt,
  })));
});

 
// GET /admin/commission
// Launch policy: 5% seller commission; no RAFMARKET buyer fee.
router.get("/admin/commission", requireAuth, requireAdmin, async (_req, res): Promise<void> => {
  res.json({ commissionPercent: 5 });
});

// PATCH /admin/commission
// Keep the launch commission fixed at 5%; changes require a reviewed code change.
router.patch("/admin/commission", requireAuth, requireAdmin, async (req, res): Promise<void> => {
  const rawValue = (req.body as { commissionPercent?: unknown })?.commissionPercent;
  const commissionPercent =
    typeof rawValue === "number" ? rawValue :
    typeof rawValue === "string" && rawValue.trim() !== "" ? Number(rawValue) : NaN;

  if (commissionPercent !== 5) {
    res.status(400).json({ error: "The launch seller commission is fixed at 5%" });
    return;
  }

  const [setting] = await db
    .insert(platformSettingsTable)
    .values({ key: "commission_percent", value: "5.0000" })
    .onConflictDoUpdate({
      target: platformSettingsTable.key,
      set: { value: "5.0000", updatedAt: new Date() },
    })
    .returning();

  res.json({ success: true, commissionPercent: Number(setting.value) });
});



// GET /admin/escrow/report
// Read-only view of held funds and seller release/refund requests. This endpoint
// never creates A2U payments and never moves Pi.
router.get("/admin/escrow/report", requireAuth, requireAdmin, async (_req, res): Promise<void> => {
  const totals = await db.execute(sql`
    SELECT
      currency,
      coalesce(sum(gross_amount::numeric) FILTER (WHERE status NOT IN ('released','refunded')), 0)::text AS "heldGross",
      coalesce(sum(commission_amount::numeric) FILTER (WHERE status NOT IN ('released','refunded')), 0)::text AS "platformCommissionHeld",
      coalesce(sum(seller_amount::numeric) FILTER (WHERE status IN ('held','release_requested','release_submitted','refund_requested','refund_submitted','disputed','manual_review')), 0)::text AS "sellerFundsHeld",
      coalesce(sum(seller_amount::numeric) FILTER (WHERE status = 'release_requested'), 0)::text AS "readyForRelease",
      coalesce(sum(seller_amount::numeric) FILTER (WHERE status = 'released'), 0)::text AS "sellerFundsReleased",
      coalesce(sum(gross_amount::numeric) FILTER (WHERE status = 'refunded'), 0)::text AS "refunded",
      count(*) FILTER (WHERE status IN ('held','refund_requested','refund_submitted','disputed','manual_review'))::int AS "heldPackages",
      count(*) FILTER (WHERE status = 'release_requested')::int AS "releaseRequests",
      count(*) FILTER (WHERE status = 'refund_requested')::int AS "refundRequests"
    FROM escrow_ledger
    GROUP BY currency
    ORDER BY currency
  `);
  const entries = await db.execute(sql`
    SELECT
      e.id,
      e.seller_order_id AS "sellerOrderId",
      e.order_id AS "orderId",
      e.seller_id AS "sellerId",
      seller.pi_username AS "sellerUsername",
      buyer.pi_username AS "buyerUsername",
      e.currency,
      e.gross_amount::text AS "grossAmount",
      e.commission_percent::text AS "commissionPercent",
      e.commission_amount::text AS "commissionAmount",
      e.seller_amount::text AS "sellerAmount",
      e.status,
      e.buyer_confirmed_at AS "buyerConfirmedAt",
      e.release_requested_at AS "releaseRequestedAt",
      e.release_txid AS "releaseTxid",
      e.released_at AS "releasedAt",
      e.refund_txid AS "refundTxid",
      e.refunded_at AS "refundedAt",
      e.last_error AS "lastError",
      e.created_at AS "createdAt"
    FROM escrow_ledger e
    INNER JOIN seller_orders so ON so.id = e.seller_order_id
    INNER JOIN orders o ON o.id = e.order_id
    LEFT JOIN users seller ON seller.id = e.seller_id
    LEFT JOIN users buyer ON buyer.id = o.user_id
    ORDER BY e.created_at DESC, e.id DESC
    LIMIT 100
  `);
  res.json({
    currencies: totals.rows,
    entries: entries.rows,
    custodyModel: "app_wallet_custody",
    payoutAutomationEnabled: false,
    refundAutomationEnabled: false,
  });
});

// GET /admin/commission/report
// Account for every Pi-confirmed order throughout seller fulfillment. Disputes and
// refund decisions remain on hold because this app does not execute refunds or payouts.
router.get("/admin/commission/report", requireAuth, requireAdmin, async (_req, res): Promise<void> => {
  const totals = await db.execute(sql`
    SELECT
      so.currency,
      coalesce(sum(so.subtotal::numeric), 0)::text AS "grossSales",
      coalesce(sum(CASE
        WHEN so.status IN ('paid', 'processing', 'shipped', 'delivered')
          OR (so.status = 'dispute_resolved' AND so.dispute_resolution = 'release_to_seller')
        THEN so.commission_amount::numeric ELSE 0 END), 0)::text AS "commissionEarned",
      coalesce(sum(CASE
        WHEN so.status IN ('paid', 'processing', 'shipped', 'delivered')
          OR (so.status = 'dispute_resolved' AND so.dispute_resolution = 'release_to_seller')
        THEN so.seller_amount::numeric ELSE 0 END), 0)::text AS "sellerShare",
      coalesce(sum(CASE
        WHEN so.status = 'disputed'
          OR (so.status = 'dispute_resolved' AND so.dispute_resolution = 'refund_to_buyer')
          OR so.status NOT IN ('paid', 'processing', 'shipped', 'delivered', 'disputed', 'dispute_resolved')
        THEN so.commission_amount::numeric ELSE 0 END), 0)::text AS "commissionOnHold",
      coalesce(sum(CASE
        WHEN so.status = 'disputed'
          OR (so.status = 'dispute_resolved' AND so.dispute_resolution = 'refund_to_buyer')
          OR so.status NOT IN ('paid', 'processing', 'shipped', 'delivered', 'disputed', 'dispute_resolved')
        THEN so.seller_amount::numeric ELSE 0 END), 0)::text AS "sellerShareOnHold",
      count(DISTINCT so.order_id)::int AS "paidOrders",
      count(so.id)::int AS "paidPackages",
      count(so.id) FILTER (WHERE
        so.status = 'disputed'
        OR (so.status = 'dispute_resolved' AND so.dispute_resolution = 'refund_to_buyer')
        OR so.status NOT IN ('paid', 'processing', 'shipped', 'delivered', 'disputed', 'dispute_resolved')
      )::int AS "heldPackages"
    FROM seller_orders so
    INNER JOIN orders o ON o.id = so.order_id
    WHERE o.status = 'paid'
    GROUP BY so.currency
    ORDER BY so.currency
  `);

  const recent = await db.execute(sql`
    SELECT
      so.id AS "sellerOrderId",
      so.order_id AS "orderId",
      so.subtotal::text AS subtotal,
      so.commission_percent::text AS "commissionPercent",
      so.commission_amount::text AS "commissionAmount",
      so.seller_amount::text AS "sellerAmount",
      so.currency,
      so.status AS "packageStatus",
      so.dispute_resolution AS "disputeResolution",
      o.created_at AS "paidOrderCreatedAt",
      o.pi_txid AS txid
    FROM seller_orders so
    INNER JOIN orders o ON o.id = so.order_id
    WHERE o.status = 'paid'
    ORDER BY o.created_at DESC, so.id DESC
    LIMIT 20
  `);

  res.json({
    currencies: totals.rows,
    recent: recent.rows,
    accountingOnly: true,
    payoutAutomationEnabled: false,
  });
});

export default router;
