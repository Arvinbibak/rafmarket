import { Router, type IRouter } from "express";
import { db, cartItemsTable, productsTable } from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import { requireAuth } from "../middlewares/auth.js";

const router: IRouter = Router();

function buildCartResponse(items: typeof cartItemsTable.$inferSelect[]) {
  const cartItems = items.map((item) => ({
    productId: item.productId,
    productName: item.productName,
    price: parseFloat(item.price),
    currency: item.currency,
    quantity: item.quantity,
    imageUrl: item.imageUrl,
  }));

  const total = cartItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const itemCount = cartItems.reduce((sum, item) => sum + item.quantity, 0);

  return { items: cartItems, total, currency: "Pi", itemCount };
}

// GET /cart
router.get("/cart", requireAuth, async (req, res): Promise<void> => {
  const items = await db.select().from(cartItemsTable).where(eq(cartItemsTable.userId, req.user!.id));
  res.json(buildCartResponse(items));
});

// DELETE /cart
router.delete("/cart", requireAuth, async (req, res): Promise<void> => {
  await db.transaction(async (tx) => {
    // Use the same per-user lock as add/edit/remove so clearing the cart
    // cannot race with a concurrent item mutation.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(0, ${req.user!.id})`);
    await tx.delete(cartItemsTable).where(eq(cartItemsTable.userId, req.user!.id));
  });
  res.sendStatus(204);
});

// POST /cart/items
router.post("/cart/items", requireAuth, async (req, res): Promise<void> => {
  const { productId, quantity } = req.body as { productId?: number; quantity?: number };
  if (!Number.isSafeInteger(productId) || !Number.isSafeInteger(quantity) || productId! < 1 || quantity! < 1) {
    res.status(400).json({ error: "productId and quantity must be positive integers" });
    return;
  }

  await db.transaction(async (tx) => {
    // Serialize additions for this user/product pair across API instances.
    // The transaction-scoped lock is released automatically on commit/rollback.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(0, ${req.user!.id})`);

    const [product] = await tx.select().from(productsTable).where(eq(productsTable.id, productId!));
    if (!product) {
      const error = new Error("Product not found");
      Object.assign(error, { statusCode: 404 });
      throw error;
    }

    const existingItems = await tx.select().from(cartItemsTable).where(
      and(eq(cartItemsTable.userId, req.user!.id), eq(cartItemsTable.productId, productId!))
    );

    if (existingItems.length > 0) {
      const [primary, ...duplicates] = existingItems;
      const combinedQuantity = existingItems.reduce((sum, item) => sum + item.quantity, quantity!);

      await tx.update(cartItemsTable)
        .set({ quantity: combinedQuantity })
        .where(eq(cartItemsTable.id, primary.id));

      // Heal any legacy duplicate rows while holding the same pair lock.
      for (const duplicate of duplicates) {
        await tx.delete(cartItemsTable).where(eq(cartItemsTable.id, duplicate.id));
      }
    } else {
      await tx.insert(cartItemsTable).values({
        userId: req.user!.id,
        productId: productId!,
        productName: product.name,
        price: product.price,
        currency: product.currency,
        quantity: quantity!,
        imageUrl: product.imageUrls?.[0] ?? null,
      });
    }
  }).catch((error: unknown) => {
    if (error instanceof Error && "statusCode" in error && error.statusCode === 404) {
      res.status(404).json({ error: "Product not found" });
      return;
    }
    throw error;
  });

  if (res.headersSent) return;
  const items = await db.select().from(cartItemsTable).where(eq(cartItemsTable.userId, req.user!.id));
  res.json(buildCartResponse(items));
});

// PATCH /cart/items/:productId
router.patch("/cart/items/:productId", requireAuth, async (req, res): Promise<void> => {
  const productId = parseInt(Array.isArray(req.params.productId) ? req.params.productId[0] : req.params.productId, 10);
  const { quantity } = req.body as { quantity?: number };

  if (!Number.isSafeInteger(productId) || productId < 1 || !Number.isSafeInteger(quantity) || quantity! < 1) {
    res.status(400).json({ error: "productId and quantity must be positive integers" });
    return;
  }

  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(0, ${req.user!.id})`);
    const existingItems = await tx.select().from(cartItemsTable).where(
      and(eq(cartItemsTable.userId, req.user!.id), eq(cartItemsTable.productId, productId))
    );
    if (existingItems.length > 0) {
      const [primary, ...duplicates] = existingItems;
      await tx.update(cartItemsTable)
        .set({ quantity: quantity! })
        .where(eq(cartItemsTable.id, primary.id));
      for (const duplicate of duplicates) {
        await tx.delete(cartItemsTable).where(eq(cartItemsTable.id, duplicate.id));
      }
    }
  });

  const items = await db.select().from(cartItemsTable).where(eq(cartItemsTable.userId, req.user!.id));
  res.json(buildCartResponse(items));
});

// DELETE /cart/items/:productId
router.delete("/cart/items/:productId", requireAuth, async (req, res): Promise<void> => {
  const productId = parseInt(Array.isArray(req.params.productId) ? req.params.productId[0] : req.params.productId, 10);
  if (!Number.isSafeInteger(productId) || productId < 1) {
    res.status(400).json({ error: "Invalid productId" });
    return;
  }

  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(0, ${req.user!.id})`);
    await tx.delete(cartItemsTable).where(
      and(eq(cartItemsTable.userId, req.user!.id), eq(cartItemsTable.productId, productId))
    );
  });
  const items = await db.select().from(cartItemsTable).where(eq(cartItemsTable.userId, req.user!.id));
  res.json(buildCartResponse(items));
});

export default router;
