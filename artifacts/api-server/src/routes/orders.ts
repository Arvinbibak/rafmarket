import { Router, type IRouter, type Request, type Response } from "express";
import {
  db,
  ordersTable,
  sellerOrdersTable,
  platformSettingsTable,
  cartItemsTable,
  productsTable,
  paymentsTable,
  usersTable,
} from "@workspace/db";
import {
  eq,
  and,
  inArray,
  gte,
  sql,
} from "drizzle-orm";
import {
  requireAuth,
  requireAdmin,
} from "../middlewares/auth.js";

const router: IRouter = Router();

// Seller suborders snapshot each seller's share at the moment the parent order is created.

const ORDER_STATUSES = [
  "pending",
  "paid",
  "processing",
  "shipped",
  "completed",
  "cancelled",
] as const;

type OrderStatus =
  (typeof ORDER_STATUSES)[number];

const PAYMENT_METHODS = [
  "pi",
] as const;

type PaymentMethod =
  (typeof PAYMENT_METHODS)[number];

type OrderItem = {
  productId: number;
  sellerId?: number;
  productName: string;
  price: number;
  currency: string;
  quantity: number;
  imageUrl: string | null;
};

function toOrder(
  row: typeof ordersTable.$inferSelect,
  buyerUsername?: string | null,
) {
  const items =
    (row.items as OrderItem[]) ?? [];

  return {
    id: row.id,
    userId: row.userId,
    buyerUsername:
      buyerUsername ?? null,
    items,
    total: Number(row.total),
    currency: row.currency,
    paymentMethod:
      row.paymentMethod,
    status: row.status,
    piPaymentId:
      row.piPaymentId,
    piTxid:
      row.piTxid,
    shippingAddress:
      row.shippingAddress,
    notes:
      row.notes,
    createdAt:
      row.createdAt,
    updatedAt:
      row.updatedAt,
  };
}


async function toOrderWithSellerOrders(
  row: typeof ordersTable.$inferSelect,
  buyerUsername?: string | null,
) {
  const sellerRows = await db
    .select({
      sellerOrder: sellerOrdersTable,
      sellerUsername: usersTable.piUsername,
    })
    .from(sellerOrdersTable)
    .leftJoin(usersTable, eq(sellerOrdersTable.sellerId, usersTable.id))
    .where(eq(sellerOrdersTable.orderId, row.id));
  const [payment] = await db
    .select({ status: paymentsTable.status })
    .from(paymentsTable)
    .where(and(
      eq(paymentsTable.orderId, row.id),
      eq(paymentsTable.userId, row.userId),
    ))
    .limit(1);

  return {
    ...toOrder(row, buyerUsername),
    paymentStatus: payment?.status ?? null,
    sellerOrders: sellerRows.map(({ sellerOrder, sellerUsername }) => ({
      id: sellerOrder.id,
      sellerId: sellerOrder.sellerId,
      sellerUsername: sellerUsername ?? null,
      items: sellerOrder.items,
      subtotal: Number(sellerOrder.subtotal),
      currency: sellerOrder.currency,
      status: sellerOrder.status,
      trackingNumber: sellerOrder.trackingNumber,
      shippingCarrier: sellerOrder.shippingCarrier,
      disputeReason: sellerOrder.disputeReason,
      disputeResolution: sellerOrder.disputeResolution,
    })),
  };
}

/* =========================================================
   GET /orders
   ========================================================= */

router.get(
  "/orders",
  requireAuth,
  async (req, res): Promise<void> => {
    const { status } =
      req.query as {
        status?: string;
      };

    if (
      status &&
      !ORDER_STATUSES.includes(
        status as OrderStatus,
      )
    ) {
      res.status(400).json({
        error:
          "Invalid order status",
        allowedStatuses:
          ORDER_STATUSES,
      });
      return;
    }

    const conditions = [
      eq(
        ordersTable.userId,
        req.user!.id,
      ),
    ];

    if (status) {
      conditions.push(
        eq(
          ordersTable.status,
          status,
        ),
      );
    }

    const rows =
      await db
        .select()
        .from(ordersTable)
        .where(
          and(...conditions),
        );

    res.json(
      rows.map((row) =>
        toOrder(
          row,
          req.user!.piUsername,
        ),
      ),
    );
  },
);

/* =========================================================
   POST /orders
   ========================================================= */

router.post(
  "/orders",
  requireAuth,
  async (req, res): Promise<void> => {
    const {
      shippingAddress,
      notes,
      paymentMethod,
    } = req.body as {
      shippingAddress?: unknown;
      notes?: unknown;
      paymentMethod?: unknown;
    };

    if (
      shippingAddress != null &&
      typeof shippingAddress !==
        "string"
    ) {
      res.status(400).json({
        error:
          "shippingAddress must be a string",
      });
      return;
    }

    if (
      notes != null &&
      typeof notes !== "string"
    ) {
      res.status(400).json({
        error:
          "notes must be a string",
      });
      return;
    }

    if (
      typeof paymentMethod !==
        "string" ||
      !PAYMENT_METHODS.includes(
        paymentMethod as PaymentMethod,
      )
    ) {
      res.status(400).json({
        error:
          "Invalid payment method",
        allowedMethods:
          PAYMENT_METHODS,
      });
      return;
    }

    const method =
      paymentMethod as PaymentMethod;

    if (method === "pi" && !(process.env.PI_API_KEY || process.env.PI_NETWORK_API_KEY)) {
      res.status(503).json({
        error: "Pi payments are not configured on the server yet",
      });
      return;
    }

    const safeShippingAddress =
      typeof shippingAddress ===
      "string"
        ? shippingAddress.trim()
        : null;

    const safeNotes =
      typeof notes === "string"
        ? notes.trim()
        : null;

    if (
      safeShippingAddress &&
      safeShippingAddress.length >
        2000
    ) {
      res.status(400).json({
        error:
          "shippingAddress is too long",
      });
      return;
    }

    if (
      safeNotes &&
      safeNotes.length > 2000
    ) {
      res.status(400).json({
        error:
          "notes is too long",
      });
      return;
    }

    const cartItems =
      await db
        .select()
        .from(cartItemsTable)
        .where(
          eq(
            cartItemsTable.userId,
            req.user!.id,
          ),
        );

    if (
      cartItems.length === 0
    ) {
      res.status(400).json({
        error:
          "Cart is empty",
      });
      return;
    }

    const productIds = [
      ...new Set(
        cartItems.map(
          (item) =>
            item.productId,
        ),
      ),
    ];

    const products =
      await db
        .select()
        .from(productsTable)
        .where(
          inArray(
            productsTable.id,
            productIds,
          ),
        );

    const productMap =
      new Map(
        products.map(
          (product) => [
            product.id,
            product,
          ],
        ),
      );

    const items: OrderItem[] = [];

    for (
      const cartItem of cartItems
    ) {
      const product =
        productMap.get(
          cartItem.productId,
        );

      if (!product) {
        res.status(409).json({
          error:
            "A product in your cart no longer exists",
          productId:
            cartItem.productId,
        });
        return;
      }

      if (
        product.status !==
        "active"
      ) {
        res.status(409).json({
          error:
            "A product in your cart is no longer available",
          productId:
            product.id,
          productName:
            product.name,
        });
        return;
      }

      if (
        !Number.isInteger(
          cartItem.quantity,
        ) ||
        cartItem.quantity < 1
      ) {
        res.status(409).json({
          error:
            "Invalid quantity in cart",
          productId:
            product.id,
        });
        return;
      }

      if (
        cartItem.quantity >
        product.stock
      ) {
        res.status(409).json({
          error:
            "Requested quantity exceeds available stock",
          productId:
            product.id,
          productName:
            product.name,
          stock:
            product.stock,
        });
        return;
      }

      const price =
        Number(product.price);

      if (
        !Number.isFinite(price) ||
        price <= 0
      ) {
        res.status(409).json({
          error:
            "Product has an invalid price",
          productId:
            product.id,
        });
        return;
      }

      if (product.currency !== "Pi") {
        res.status(409).json({
          error:
            "Product has an unsupported currency",
          productId:
            product.id,
          currency:
            product.currency,
        });
        return;
      }

      items.push({
        productId:
          product.id,
        sellerId:
          product.sellerId,
        productName:
          product.name,
        price,
        currency:
          product.currency,
        quantity:
          cartItem.quantity,
        imageUrl:
          product.imageUrls?.[0] ??
          null,
      });
    }

    /* -----------------------------------------------------
       Make sure all products use exactly one currency.
       ----------------------------------------------------- */

    const currencies = [
      ...new Set(
        items.map(
          (item) =>
            item.currency,
        ),
      ),
    ];

    if (
      currencies.length !== 1
    ) {
      res.status(409).json({
        error:
          "All order items must use the same currency",
        currencies,
      });
      return;
    }

    const productCurrency =
      currencies[0];

    /* -----------------------------------------------------
       Payment method must match product currency.
       ----------------------------------------------------- */

    if (
      method === "pi" &&
      productCurrency !== "Pi"
    ) {
      res.status(409).json({
        error:
          "Pi payment requires Pi products",
        paymentMethod:
          method,
        currency:
          productCurrency,
      });
      return;
    }

    const total =
      items.reduce(
        (
          sum,
          item,
        ) =>
          sum +
          item.price *
            item.quantity,
        0,
      );

    if (
      !Number.isFinite(total) ||
      total <= 0
    ) {
      res.status(409).json({
        error:
          "Invalid order total",
      });
      return;
    }

    /* -----------------------------------------------------
       Create order.
       ----------------------------------------------------- */

    const [commissionSetting] = await db
      .select()
      .from(platformSettingsTable)
      .where(eq(platformSettingsTable.key, "commission_percent"))
      .limit(1);
    const commissionPercent = commissionSetting
      ? Number(commissionSetting.value)
      : 5;

    if (!Number.isFinite(commissionPercent) || commissionPercent < 0 || commissionPercent > 30) {
      res.status(500).json({ error: "Marketplace commission setting is invalid" });
      return;
    }

    const itemsBySeller = new Map<number, OrderItem[]>();
    for (const item of items) {
      if (!item.sellerId) {
        res.status(409).json({
          error: "A product is missing its seller",
          productId: item.productId,
        });
        return;
      }
      const sellerItems = itemsBySeller.get(item.sellerId) ?? [];
      sellerItems.push(item);
      itemsBySeller.set(item.sellerId, sellerItems);
    }

    let order: typeof ordersTable.$inferSelect | null;
    try {
      order = await db.transaction(async (tx) => {
        // Share the per-user advisory lock with every cart mutation. This makes
        // checkout atomic with add/edit/remove/clear operations across API instances.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(0, ${req.user!.id})`);

        // Claim the cart snapshot inside this transaction so two concurrent checkout
        // requests cannot create duplicate orders from the same cart.
        const claimedCart = await tx
          .delete(cartItemsTable)
          .where(eq(cartItemsTable.userId, req.user!.id))
          .returning({
            productId: cartItemsTable.productId,
            quantity: cartItemsTable.quantity,
          });
        const expectedCartSnapshot = cartItems
          .map((item) => `${item.productId}:${item.quantity}`)
          .sort();
        const claimedCartSnapshot = claimedCart
          .map((item) => `${item.productId}:${item.quantity}`)
          .sort();
        if (JSON.stringify(claimedCartSnapshot) !== JSON.stringify(expectedCartSnapshot)) {
          throw new Error("CART_CHANGED_DURING_CHECKOUT");
        }

        // Reserve every product atomically with order creation. A concurrent checkout
        // cannot oversell stock, and any failed reservation rolls the whole transaction back.
        for (const item of items) {
          const [reserved] = await tx
            .update(productsTable)
            .set({
              stock: sql`${productsTable.stock} - ${item.quantity}`,
              status: sql<string>`CASE WHEN ${productsTable.stock} - ${item.quantity} <= 0 THEN 'sold_out' ELSE 'active' END`,
            })
            .where(and(
              eq(productsTable.id, item.productId),
              eq(productsTable.status, "active"),
              gte(productsTable.stock, item.quantity),
            ))
            .returning({ id: productsTable.id });

          if (!reserved) {
            throw new Error("STOCK_RESERVATION_FAILED");
          }
        }

        const [createdOrder] = await tx
          .insert(ordersTable)
          .values({
            userId: req.user!.id,
            items,
            total: total.toFixed(6),
            currency: productCurrency,
            paymentMethod: method,
            status: "pending",
            shippingAddress: safeShippingAddress,
            notes: safeNotes,
          })
          .returning();

        if (!createdOrder) return null;

        for (const [sellerId, sellerItems] of itemsBySeller) {
          const subtotal = sellerItems.reduce(
            (sum, item) => sum + item.price * item.quantity,
            0,
          );
          const commissionAmount = Math.round(
            subtotal * commissionPercent / 100 * 1_000_000,
          ) / 1_000_000;
          const sellerAmount = Math.round(
            (subtotal - commissionAmount) * 1_000_000,
          ) / 1_000_000;

          await tx.insert(sellerOrdersTable).values({
            orderId: createdOrder.id,
            sellerId,
            items: sellerItems.map(({ sellerId: _sellerId, ...item }) => item),
            subtotal: subtotal.toFixed(6),
            commissionPercent: commissionPercent.toFixed(4),
            commissionAmount: commissionAmount.toFixed(6),
            sellerAmount: sellerAmount.toFixed(6),
            currency: productCurrency,
            status: "pending",
          });
        }

        return createdOrder;
      });
    } catch (error) {
      if (error instanceof Error && error.message === "STOCK_RESERVATION_FAILED") {
        res.status(409).json({
          error: "Product stock changed during checkout. Please refresh your cart and try again.",
        });
        return;
      }
      if (error instanceof Error && error.message === "CART_CHANGED_DURING_CHECKOUT") {
        res.status(409).json({
          error: "Your cart changed during checkout. Please refresh it and try again.",
        });
        return;
      }
      throw error;
    }

    if (!order) {
      res.status(500).json({
        error: "Failed to create order",
      });
      return;
    }

    res.status(201).json(
      await toOrderWithSellerOrders(
        order,
        req.user!.piUsername,
      ),
    );
  },
);


/* =========================================================
   PATCH /orders/:id/items/:productId
   Set the quantity of one item in an unpaid order.
   DELETE on the same path removes the item.
   ========================================================= */
async function mutatePendingOrderItem(req: Request, res: Response, remove: boolean): Promise<void> {
  const orderId = Number(req.params.id);
  const productId = Number(req.params.productId);
  const requestedQuantity = remove ? 0 : Number(req.body?.quantity);
  if (!Number.isInteger(orderId) || orderId <= 0 || !Number.isInteger(productId) || productId <= 0) {
    res.status(400).json({ error: "Valid order and product IDs are required" }); return;
  }
  if (!remove && (!Number.isInteger(requestedQuantity) || requestedQuantity < 1 || requestedQuantity > 99)) {
    res.status(400).json({ error: "Quantity must be a whole number between 1 and 99" }); return;
  }
  try {
    const updatedOrder = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(0, ${req.user!.id})`);
      const [order] = await tx.select().from(ordersTable).where(and(
        eq(ordersTable.id, orderId), eq(ordersTable.userId, req.user!.id),
      )).for("update");
      if (!order) throw new Error("ORDER_NOT_FOUND");
      if (order.status !== "pending" || order.paymentMethod !== "pi" || order.currency !== "Pi" || order.piTxid || order.piPaymentId) {
        throw new Error("ORDER_NOT_EDITABLE");
      }
      const [payment] = await tx.select().from(paymentsTable).where(and(
        eq(paymentsTable.orderId, order.id), eq(paymentsTable.userId, req.user!.id),
      )).limit(1);
      if (payment && payment.status !== "cancelled") throw new Error("PAYMENT_IN_PROGRESS");

      const currentItems = (order.items as OrderItem[]) ?? [];
      const currentIndex = currentItems.findIndex((item) => item.productId === productId);
      const currentItem = currentIndex >= 0 ? currentItems[currentIndex] : undefined;
      if (remove && !currentItem) throw new Error("ORDER_ITEM_NOT_FOUND");
      if (remove && currentItems.length === 1) throw new Error("LAST_ORDER_ITEM");

      let nextItems: OrderItem[];
      let stockDelta = 0;
      if (remove) {
        nextItems = currentItems.filter((item) => item.productId !== productId);
        stockDelta = -currentItem!.quantity;
      } else {
        const [product] = await tx.select().from(productsTable).where(eq(productsTable.id, productId)).limit(1);
        if (!product || product.currency !== "Pi") throw new Error("PRODUCT_UNAVAILABLE");
        const previousQuantity = currentItem?.quantity ?? 0;
        stockDelta = requestedQuantity - previousQuantity;
        if (stockDelta > 0 && product.status !== "active") throw new Error("PRODUCT_UNAVAILABLE");
        if (stockDelta > 0 && product.stock < stockDelta) throw new Error("INSUFFICIENT_STOCK");
        const nextItem: OrderItem = currentItem
          ? { ...currentItem, quantity: requestedQuantity }
          : {
              productId: product.id, sellerId: product.sellerId, productName: product.name,
              price: Number(product.price), currency: product.currency, quantity: requestedQuantity,
              imageUrl: product.imageUrls?.[0] ?? null,
            };
        if (!Number.isFinite(nextItem.price) || nextItem.price <= 0 || !nextItem.sellerId) throw new Error("PRODUCT_INVALID");
        nextItems = currentIndex >= 0
          ? currentItems.map((item, index) => index === currentIndex ? nextItem : item)
          : [...currentItems, nextItem];
      }

      if (stockDelta > 0) {
        const [reserved] = await tx.update(productsTable).set({
          stock: sql`${productsTable.stock} - ${stockDelta}`,
          status: sql<string>`CASE WHEN ${productsTable.stock} - ${stockDelta} <= 0 THEN 'sold_out' ELSE 'active' END`,
        }).where(and(
          eq(productsTable.id, productId), eq(productsTable.status, "active"), gte(productsTable.stock, stockDelta),
        )).returning({ id: productsTable.id });
        if (!reserved) throw new Error("INSUFFICIENT_STOCK");
      } else if (stockDelta < 0) {
        const releaseQuantity = Math.abs(stockDelta);
        await tx.update(productsTable).set({
          stock: sql`${productsTable.stock} + ${releaseQuantity}`,
          status: sql<string>`CASE WHEN ${productsTable.status} = 'sold_out' THEN 'active' ELSE ${productsTable.status} END`,
        }).where(eq(productsTable.id, productId));
      }

      const total = nextItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
      if (!Number.isFinite(total) || total <= 0) throw new Error("INVALID_ORDER_TOTAL");
      const [commissionSetting] = await tx.select().from(platformSettingsTable)
        .where(eq(platformSettingsTable.key, "commission_percent")).limit(1);
      const commissionPercent = commissionSetting ? Number(commissionSetting.value) : 5;
      if (!Number.isFinite(commissionPercent) || commissionPercent < 0 || commissionPercent > 30) throw new Error("INVALID_COMMISSION");

      await tx.delete(sellerOrdersTable).where(eq(sellerOrdersTable.orderId, order.id));
      const itemsBySeller = new Map<number, OrderItem[]>();
      for (const item of nextItems) {
        if (!item.sellerId) throw new Error("PRODUCT_INVALID");
        const group = itemsBySeller.get(item.sellerId) ?? [];
        group.push(item); itemsBySeller.set(item.sellerId, group);
      }
      for (const [sellerId, sellerItems] of itemsBySeller) {
        const subtotal = sellerItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
        const commissionAmount = Math.round(subtotal * commissionPercent / 100 * 1_000_000) / 1_000_000;
        const sellerAmount = Math.round((subtotal - commissionAmount) * 1_000_000) / 1_000_000;
        await tx.insert(sellerOrdersTable).values({
          orderId: order.id, sellerId,
          items: sellerItems.map(({ sellerId: _sellerId, ...item }) => item),
          subtotal: subtotal.toFixed(6), commissionPercent: commissionPercent.toFixed(4),
          commissionAmount: commissionAmount.toFixed(6), sellerAmount: sellerAmount.toFixed(6),
          currency: "Pi", status: "pending",
        });
      }
      const [saved] = await tx.update(ordersTable).set({
        items: nextItems, total: total.toFixed(6),
      }).where(and(
        eq(ordersTable.id, order.id), eq(ordersTable.userId, req.user!.id), eq(ordersTable.status, "pending"),
      )).returning();
      if (!saved) throw new Error("ORDER_NOT_EDITABLE");
      return saved;
    });
    res.json(await toOrderWithSellerOrders(updatedOrder, req.user!.piUsername));
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    const responses: Record<string, { status: number; error: string }> = {
      ORDER_NOT_FOUND: { status: 404, error: "Order not found" },
      ORDER_ITEM_NOT_FOUND: { status: 404, error: "This product is not in the order" },
      ORDER_NOT_EDITABLE: { status: 409, error: "Only unpaid pending orders can be edited" },
      PAYMENT_IN_PROGRESS: { status: 409, error: "This order already has a Pi payment attempt. Complete or cancel it with Pi before editing the order." },
      LAST_ORDER_ITEM: { status: 409, error: "An order must contain at least one product. Cancel the order instead of removing its last item." },
      PRODUCT_UNAVAILABLE: { status: 409, error: "This product is no longer available for Pi orders" },
      PRODUCT_INVALID: { status: 409, error: "This product has invalid pricing or seller information" },
      INSUFFICIENT_STOCK: { status: 409, error: "There is not enough stock for the requested quantity" },
      INVALID_ORDER_TOTAL: { status: 409, error: "The updated order total is invalid" },
      INVALID_COMMISSION: { status: 500, error: "Marketplace commission setting is invalid" },
    };
    const response = responses[code];
    if (response) { res.status(response.status).json({ error: response.error }); return; }
    throw error;
  }
}

router.patch("/orders/:id/items/:productId", requireAuth, async (req, res): Promise<void> => {
  await mutatePendingOrderItem(req, res, false);
});
router.delete("/orders/:id/items/:productId", requireAuth, async (req, res): Promise<void> => {
  await mutatePendingOrderItem(req, res, true);
});

/* =========================================================
   GET /orders/:id
   ========================================================= */

router.get(
  "/orders/:id",
  requireAuth,
  async (req, res): Promise<void> => {
    const id =
      parseInt(
        Array.isArray(
          req.params.id,
        )
          ? req.params.id[0]
          : req.params.id,
        10,
      );

    if (
      !Number.isInteger(id) ||
      id <= 0
    ) {
      res.status(400).json({
        error:
          "Invalid order id",
      });
      return;
    }

    const [order] =
      await db
        .select()
        .from(ordersTable)
        .where(
          and(
            eq(
              ordersTable.id,
              id,
            ),
            eq(
              ordersTable.userId,
              req.user!.id,
            ),
          ),
        );

    if (!order) {
      res.status(404).json({
        error:
          "Order not found",
      });
      return;
    }

    res.json(
      await toOrderWithSellerOrders(
        order,
        req.user!.piUsername,
      ),
    );
  },
);

/* =========================================================
   PATCH /orders/:id/status
   Admin only
   ========================================================= */

router.patch(
  "/orders/:id/status",
  requireAuth,
  requireAdmin,
  async (req, res): Promise<void> => {
    const id =
      parseInt(
        Array.isArray(
          req.params.id,
        )
          ? req.params.id[0]
          : req.params.id,
        10,
      );

    if (
      !Number.isInteger(id) ||
      id <= 0
    ) {
      res.status(400).json({
        error:
          "Invalid order id",
      });
      return;
    }

    const {
      status,
      notes,
    } = req.body as {
      status?: unknown;
      notes?: unknown;
    };

    if (
      typeof status !==
        "string" ||
      !ORDER_STATUSES.includes(
        status as OrderStatus,
      )
    ) {
      res.status(400).json({
        error:
          "Invalid order status",
        allowedStatuses:
          ORDER_STATUSES,
      });
      return;
    }

    if (
      notes != null &&
      typeof notes !== "string"
    ) {
      res.status(400).json({
        error:
          "notes must be a string",
      });
      return;
    }

    if (
      typeof notes ===
        "string" &&
      notes.length > 2000
    ) {
      res.status(400).json({
        error:
          "notes is too long",
      });
      return;
    }

    // Admins may manage fulfillment after verified payment, but may not
    // manufacture payment success or bypass the Pi-verified cancellation flow.
    if (status === "paid" || status === "cancelled" || status === "pending") {
      res.status(409).json({
        error: "This status can only be set by the verified checkout/payment flow",
      });
      return;
    }

    const update:
      Partial<
        typeof ordersTable.$inferInsert
      > = {
      status,
    };

    if (
      typeof notes ===
      "string"
    ) {
      update.notes =
        notes.trim();
    }

    const allowedPreviousStatuses: OrderStatus[] =
      status === "processing"
        ? ["paid"]
        : status === "shipped"
          ? ["paid", "processing"]
          : ["paid", "processing", "shipped"];

    const [order] =
      await db
        .update(ordersTable)
        .set(update)
        .where(and(
          eq(ordersTable.id, id),
          inArray(ordersTable.status, allowedPreviousStatuses),
        ))
        .returning();

    if (!order) {
      const [existing] = await db
        .select({ id: ordersTable.id, status: ordersTable.status })
        .from(ordersTable)
        .where(eq(ordersTable.id, id));

      if (!existing) {
        res.status(404).json({ error: "Order not found" });
      } else {
        res.status(409).json({
          error: "Only paid orders can move to fulfillment statuses; payment and cancellation are handled by verified flows",
          currentStatus: existing.status,
        });
      }
      return;
    }

    const [user] =
      await db
        .select()
        .from(usersTable)
        .where(
          eq(
            usersTable.id,
            order.userId,
          ),
        );

    res.json(
      toOrder(
        order,
        user?.piUsername,
      ),
    );
  },
);

export default router;